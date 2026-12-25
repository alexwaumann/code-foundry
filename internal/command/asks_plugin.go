package command

import (
	"cmp"
	"context"
	"fmt"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace"
)

// A plugin runs as the user, outside any sandbox, once it is enabled; so does the build
// command of a dev plugin that is watched. A sandboxed thread that installs one, enables
// one, links one or updates one that is on asks, and the card says what it is, where it comes
// from and what it can do then (docs/PLUGIN-ACTIONS.md "What asks first"). The user's own
// updates do not ask again: they agreed to the source. What a yes carries out is pinned where it
// can be: a registry's version, and the consent text by its digest, so that a plugin that
// changed in between is refused.

// installPluginAsk is plugin.install's question.
func installPluginAsk(b PluginRegistryBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		ref := a.String("ref")
		if err := shown("ref", ref); err != nil {
			return nil, err
		}
		src := installSource(ctx, b, ref)
		note := src.from + src.runs
		if a.Bool("enable") {
			note += " It is enabled at once."
		} else {
			note += " It stays off until it is enabled, which asks again."
		}
		if a.Bool("force") {
			note += takeoverWarning
		}
		args := map[string]string{"ref": src.ref, "enable": strconv.FormatBool(a.Bool("enable")), "force": strconv.FormatBool(a.Bool("force"))}
		return &request.Ask{
			Title: "Install the plugin " + src.what + "?", Summary: "Install the plugin " + src.ref,
			Note: note, Allow: "Install", Deny: denyLabel,
			Call: &request.Call{Command: "plugin.install", Args: args},
		}, nil
	}
}

// updatePluginAsk is plugin.update's question, when a plugin that is on has a newer version on
// offer: the new code runs at once. One that is off runs nothing until it is enabled, which asks.
// plugins (may be nil: every plugin counts as on) says which are on.
func updatePluginAsk(b PluginRegistryBackend, plugins PluginBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		if a.Bool("check") {
			return nil, nil
		}
		ups, err := b.Update(ctx, a.String("plugin"), true, false)
		if err != nil {
			return nil, nil // the call says it
		}
		var on []PluginUpdate
		for _, u := range ups {
			if u.HostVersion != "" || u.InstalledFrom != "" || u.Error != "" {
				continue // not offered: the call says why
			}
			if plugins != nil {
				if p, ok := pluginByName(ctx, plugins, u.Name); ok && !p.GetEnabled() {
					continue
				}
			}
			if err := shown("plugin", u.Name+u.Version+u.Registry); err != nil {
				return nil, err
			}
			on = append(on, u)
		}
		version := func(u PluginUpdate) string {
			return strings.TrimPrefix(u.CurrentVersion, "v") + " to " + strings.TrimPrefix(u.Version, "v") + ", from the registry " + u.Registry
		}
		switch name := a.String("plugin"); {
		case len(on) == 0:
			return nil, nil
		case name != "":
			return &request.Ask{
				Title: "Update the plugin " + name + "?", Summary: "Update the plugin " + name,
				Note:  "From " + version(on[0]) + ". The new version starts at once, and it can read your files and run programs as you.",
				Allow: "Update", Deny: denyLabel,
				Call: &request.Call{Command: "plugin.update", Args: map[string]string{"plugin": name}},
			}, nil
		}
		names, offers := make([]string, len(on)), make([]string, len(on))
		for i, u := range on {
			names[i], offers[i] = u.Name, u.Name+" "+version(u)
		}
		return &request.Ask{
			Title: "Update the plugins that are on?", Summary: "Update the plugins " + strings.Join(names, ", "),
			Note: "On offer now: " + strings.Join(offers, "; ") + ". The new versions start at once, and they can read your files and run programs as you. " +
				"What is on offer when you allow it is what updates.",
			Allow: "Update", Deny: denyLabel,
			Call: &request.Call{Command: "plugin.update", Args: map[string]string{}},
		}, nil
	}
}

// enablePluginAsk is plugin.enable's question: nothing to ask of a plugin that is on, or of
// turning one off.
func enablePluginAsk(b PluginBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		if !a.Bool("enabled") {
			return nil, nil
		}
		p, ok := pluginByName(ctx, b, a.String("plugin"))
		if !ok || p.GetEnabled() {
			return nil, nil // the call says what is wrong, or does nothing
		}
		args := map[string]string{"plugin": p.GetName(), "enabled": "true"}
		note := "The user enabled it before. It starts again, with the access it had."
		if p.GetNeedsConsent() {
			note = consentFacts(p.GetConsentText())
			args["consent-digest"] = ConfirmDigest(p.GetConsentText())
		}
		ask := &request.Ask{
			Title: "Enable the plugin " + pluginTitle(p) + "?", Summary: "Enable the plugin " + p.GetName(),
			Note: note, Allow: "Enable", Deny: denyLabel,
			Call: &request.Call{Command: "plugin.enable", Args: args},
		}
		// A dev plugin that is watched builds again once it is on: the card shows the build.
		build, err := watchedBuild(ctx, b, p)
		if err != nil {
			return nil, err
		}
		if build != "" {
			if err := shown("build", build); err != nil {
				return nil, err
			}
			ask.Command = build
			ask.Title, ask.Allow = "Enable the plugin "+pluginTitle(p)+" and run its build outside the sandbox?", "Enable and build"
			ask.Note += " " + buildNote(p.GetDevPath())
		}
		return ask, nil
	}
}

// watchedBuild is the build that dev plugin p runs once it is on, as its dry run says it:
// "" for a plugin that is no dev plugin or not watched. A dry run that fails (its folder is gone,
// or its manifest does not read) fails the call: a card could not say what a yes would run.
func watchedBuild(ctx context.Context, b PluginBackend, p *v1.Plugin) (string, error) {
	if !p.GetDev() || p.GetDevPath() == "" {
		return "", nil
	}
	dry, err := b.Dev(ctx, DevPluginParams{Path: p.GetDevPath(), DryRun: true})
	if err != nil {
		return "", fmt.Errorf("what enabling the plugin %s would build cannot be read from %s, so nothing was asked: %w", p.GetName(), tildePath(p.GetDevPath()), err)
	}
	if dry == nil || !dry.Plugin.GetDevWatch() {
		return "", nil
	}
	return dry.Plugin.GetDevBuild().GetCommand(), nil
}

// buildNote is what a card says of a dev plugin's build in dir.
func buildNote(dir string) string {
	return "The build runs in " + tildePath(dir) + " with your login shell, now and each time a file there changes, and does what the files there say then."
}

// devPluginAsk is the question of plugin.install with a folder that it enables or builds:
// when it links a plugin that has not been agreed to, turns one on again, or starts a build that
// is not running already (a watch, a new build command, another folder). A thread that works on
// a plugin calls it again and again, so a yes to the build alone may stand for the rest of the
// thread.
func devPluginAsk(b PluginBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		path := devParams(a).Path
		dry, err := b.Dev(ctx, DevPluginParams{Path: path, DryRun: true, Force: a.Bool("force")})
		if err != nil || dry == nil {
			return nil, nil // the call refuses it
		}
		p := dry.Plugin // as it is once linked
		now, _ := pluginByName(ctx, b, p.GetName())
		build := cmp.Or(strings.TrimSpace(a.String("build")), p.GetDevBuild().GetCommand())
		watch := p.GetDevWatch()
		if a.Has("watch") {
			watch = a.Bool("watch")
		}
		running := now.GetDevWatch() && now.GetDevPath() == p.GetDevPath() && now.GetDevBuild().GetCommand() == build
		builds, enables := watch && build != "" && !running, !now.GetEnabled()
		if !dry.NeedsConsent && !builds && !enables {
			return nil, nil
		}
		if err := shown("build", build); err != nil {
			return nil, err
		}
		// enable keeps the call on this way when it gives neither --watch nor --build.
		args := map[string]string{"ref": path, "enable": "true", "force": strconv.FormatBool(a.Bool("force"))}
		if a.Has("watch") {
			args["watch"] = strconv.FormatBool(watch)
		}
		if a.Has("build") {
			args["build"] = a.String("build")
		}
		ask := &request.Ask{Summary: "Develop the plugin " + p.GetName() + " in " + tildePath(p.GetDevPath()), Deny: denyLabel,
			Call: &request.Call{Command: "plugin.install", Args: args}}
		var notes []string
		switch {
		case dry.NeedsConsent:
			ask.Title, ask.Allow = "Link and enable the plugin "+pluginTitle(p)+"?", "Enable"
			notes = append(notes, consentFacts(dry.ConsentText))
			args["consent-digest"] = ConfirmDigest(dry.ConsentText)
		case enables:
			ask.Title, ask.Allow = "Enable the plugin "+pluginTitle(p)+"?", "Enable"
			notes = append(notes, "The user enabled it before. It starts again, with the access it had.")
		}
		if builds {
			ask.Command = build
			if ask.Title == "" {
				ask.Title, ask.Allow, ask.InThread = "Run the build of the plugin "+pluginTitle(p)+" outside the sandbox?", "Run the build", true
			} else {
				ask.Title, ask.Allow = "Enable the plugin "+pluginTitle(p)+" and run its build outside the sandbox?", "Enable and build"
			}
			notes = append(notes, buildNote(p.GetDevPath()))
		}
		ask.Note = strings.Join(notes, " ")
		return ask, nil
	}
}

// takeoverWarning is what --force can delete, as the consent says it (installConsent).
const takeoverWarning = " If it takes the name of a plugin from another source, that plugin's secrets, data and threads are deleted."

// consentFacts is the consent text without its question: where the plugin comes from and
// what it can do ("Enable X 1.0? It comes from … It can …").
func consentFacts(text string) string {
	if _, rest, ok := strings.Cut(text, "? "); ok {
		return rest
	}
	return text
}

// pluginTitle is what the user knows plugin p by.
func pluginTitle(p *v1.Plugin) string {
	name := cmp.Or(p.GetDisplayName(), p.GetName())
	if v := p.GetVersion(); v != "" {
		name += " " + strings.TrimPrefix(v, "v")
	}
	return name
}

// pluginSource is what an install of ref brings: what it is, where from, what it can do, and
// ref pinned to the version the user is shown when a registry lists it.
type pluginSource struct {
	ref, what, from, runs string
}

func installSource(ctx context.Context, b PluginRegistryBackend, ref string) pluginSource {
	s := pluginSource{ref: ref, what: ref, runs: "It can read your files and run programs as you."}
	switch {
	case strings.HasPrefix(ref, "/") || strings.HasPrefix(ref, "~"):
		s.what, s.from = "in "+ref, "It is linked from that folder. "
	case strings.Contains(ref, "/"):
		s.from = "It comes from the GitHub releases of " + strings.SplitN(ref, "@", 2)[0] + ". "
	default:
		res, err := b.Browse(ctx, connect.NewRequest(&v1.BrowsePluginsRequest{}))
		if err != nil {
			break
		}
		name, version, _ := strings.Cut(ref, "@")
		for _, e := range res.Msg.GetEntries() {
			if e.GetName() != name {
				continue
			}
			version = cmp.Or(version, e.GetVersion())
			s.what = cmp.Or(e.GetDisplayName(), name) + " " + strings.TrimPrefix(version, "v")
			if e.GetBundled() {
				// Its name restores the app's own version, without a download.
				s.from, s.runs = "It comes with the app. ", "It adds pages that can read your files and use Code Foundry for you."
				break
			}
			s.ref = name + "@" + version
			s.from = "It comes from the registry " + e.GetRegistry() + ". "
			break
		}
	}
	return s
}

// installSkillAsk is skill.install's question. Claude Code loads what it installs in every new
// session, in Code Foundry and outside it: a skill is read by the model, and a Claude Code
// plugin can also bring hooks and MCP servers, which run as the user outside any sandbox.
func installSkillAsk(skills SkillBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(_ context.Context, _ Context, a Args) (*request.Ask, error) {
		e, err := skills.EntryRef(a.String("skill"), marketplace.Kind(a.String("kind")))
		if err != nil {
			return nil, nil // the call says it
		}
		args := map[string]string{"skill": e.Name, "kind": string(e.Kind)}
		what, note := "skill", skillFrom(e.Registry, e.Tier, e.By)+skillLoads(e.Kind, "it")
		if e.SetupScript != "" {
			note += " It has a setup script, which runs outside the sandbox when it is set up."
		}
		if e.Kind == marketplace.KindPlugin {
			args["skill"] = e.Name + "@" + e.Registry
			what = "Claude Code plugin"
		}
		if err := shown("skill", e.Name+e.By); err != nil {
			return nil, err
		}
		return &request.Ask{
			Title: "Install the " + what + " " + e.Name + "?", Summary: "Install the " + what + " " + e.Name,
			Note: note, Allow: "Install", Deny: denyLabel,
			Call: &request.Call{Command: "skill.install", Args: args},
		}, nil
	}
}
