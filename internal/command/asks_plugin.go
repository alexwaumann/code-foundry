package command

import (
	"cmp"
	"context"
	"errors"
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
// can be: a registry's version, the versions an update offers, and the consent text by its
// digest, so that a plugin that changed in between is refused. A lookup that fails refuses the
// call (unworkable): a card that could not be worked out is no question at all.

// installPluginAsk is plugin.install's question.
func installPluginAsk(b PluginRegistryBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		ref := a.String("ref")
		if err := shown("ref", ref); err != nil {
			return nil, err
		}
		src, err := installSource(ctx, b, ref, a.Bool("fresh"))
		if err != nil {
			return nil, err
		}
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
// plugins (may be nil: every plugin counts as on) says which are on. It reads the registries as
// the call does (--fresh), and the call is held to the versions it named, or to none when it
// found none (heldOffers).
func updatePluginAsk(b PluginRegistryBackend, plugins PluginBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		if a.Bool("check") {
			return nil, nil // it installs nothing
		}
		ups, err := b.Update(ctx, a.String("plugin"), true, a.Bool("fresh"))
		if err != nil {
			return nil, unworkable("the updates on offer", err)
		}
		on, err := updatesOfPluginsOn(ctx, plugins, ups)
		if err != nil {
			return nil, err
		}
		if len(on) == 0 {
			return nil, nil
		}
		version := func(u PluginUpdate) string {
			return strings.TrimPrefix(u.CurrentVersion, "v") + " to " + strings.TrimPrefix(u.Version, "v") + ", from the registry " + u.Registry
		}
		asked := map[string]string{}
		for _, u := range on {
			asked[u.Name] = u.Version
		}
		args := map[string]string{askedOffersArg.Name: offersArg(asked)}
		if name := a.String("plugin"); name != "" {
			args["plugin"] = name
			return &request.Ask{
				Title: "Update the plugin " + name + "?", Summary: "Update the plugin " + name,
				Note:  "From " + version(on[0]) + ". The new version starts at once, and it can read your files and run programs as you.",
				Allow: "Update", Deny: denyLabel,
				Call: &request.Call{Command: "plugin.update", Args: args},
			}, nil
		}
		names, offers := make([]string, len(on)), make([]string, len(on))
		for i, u := range on {
			names[i], offers[i] = u.Name, u.Name+" "+version(u)
		}
		return &request.Ask{
			Title: "Update the plugins that are on?", Summary: "Update " + strings.Join(names, ", "),
			Note: "On offer: " + strings.Join(offers, "; ") + ". The new versions start at once, and they can read your files and run programs as you. " +
				"If another version is on offer by the time you allow it, nothing is updated.",
			Allow: "Update", Deny: denyLabel,
			Call: &request.Call{Command: "plugin.update", Args: args},
		}, nil
	}
}

// updatesOfPluginsOn are the updates in ups that are offered for a plugin that is on, or that is
// not in plugins' list; with plugins nil, every offered one.
func updatesOfPluginsOn(ctx context.Context, plugins PluginBackend, ups []PluginUpdate) ([]PluginUpdate, error) {
	off := map[string]bool{}
	if plugins != nil {
		res, err := plugins.List(ctx, connect.NewRequest(&v1.ListPluginsRequest{}))
		if err != nil {
			return nil, unworkable("which plugins are on", err)
		}
		for _, p := range res.Msg.GetPlugins() {
			off[p.GetName()] = !p.GetEnabled()
		}
	}
	var on []PluginUpdate
	for _, u := range ups {
		if u.HostVersion != "" || u.InstalledFrom != "" || u.Error != "" || off[u.Name] {
			continue // not offered (the call says why), or off
		}
		if err := shown("plugin", u.Name+u.Version+u.Registry); err != nil {
			return nil, err
		}
		on = append(on, u)
	}
	return on, nil
}

// enablePluginAsk is plugin.enable's question: nothing to ask of a plugin that is on, or of
// turning one off.
func enablePluginAsk(b PluginBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		if !a.Bool("enabled") {
			return nil, nil
		}
		p, err := pluginNamed(ctx, b, a.String("plugin"))
		switch {
		case err != nil:
			return nil, unworkable("the plugin", err)
		case p == nil:
			return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("no plugin %q is installed", a.String("plugin")))
		case p.GetEnabled():
			return nil, nil // it does nothing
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
		if err == nil && dry == nil {
			err = errors.New("its dry run said nothing")
		}
		if err != nil {
			return nil, unworkable("what linking "+tildePath(path)+" would run", err)
		}
		p := dry.Plugin                              // as it is once linked
		now, err := pluginNamed(ctx, b, p.GetName()) // nil for a plugin linked anew
		if err != nil {
			return nil, unworkable("the plugin", err)
		}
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

// installSource is what an install of ref brings. A registry's name is read as the install reads
// it, fresh when the call says so or when the cached index does not list it: one that no registry
// lists refuses the call, as the install would.
func installSource(ctx context.Context, b PluginRegistryBackend, ref string, fresh bool) (pluginSource, error) {
	s := pluginSource{ref: ref, what: ref, runs: "It can read your files and run programs as you."}
	switch {
	case strings.HasPrefix(ref, "/") || strings.HasPrefix(ref, "~"):
		s.what, s.from = "in "+ref, "It is linked from that folder. "
		return s, nil
	case strings.Contains(ref, "/"):
		// The title names the repository; where it comes from and which release, the line under it.
		repo, version, _ := strings.Cut(ref, "@")
		s.what = repo[strings.LastIndex(repo, "/")+1:]
		if version != "" {
			s.from = "It comes from the GitHub release " + version + " of " + repo + ". "
		} else {
			s.from = "It comes from the GitHub releases of " + repo + ". "
		}
		return s, nil
	}
	name, version, _ := strings.Cut(ref, "@")
	e, err := registryEntry(ctx, b, name, fresh)
	if err == nil && e == nil && !fresh {
		e, err = registryEntry(ctx, b, name, true) // the cached index may predate it
	}
	switch {
	case err != nil:
		return s, unworkable("the registries", err)
	case e == nil:
		return s, connect.NewError(connect.CodeNotFound, fmt.Errorf("no plugin %q in the registries", name))
	}
	version = cmp.Or(version, e.GetVersion())
	s.what = cmp.Or(e.GetDisplayName(), name) + " " + strings.TrimPrefix(version, "v")
	if e.GetBundled() {
		// Its name restores the app's own version, without a download.
		s.from, s.runs = "It comes with the app. ", "It adds pages that can read your files and use Code Foundry for you."
		return s, nil
	}
	s.ref = name + "@" + version
	s.from = "It comes from the registry " + e.GetRegistry() + ". "
	return s, nil
}

// registryEntry is the registries' entry called name, nil when none lists it.
func registryEntry(ctx context.Context, b PluginRegistryBackend, name string, fresh bool) (*v1.PluginIndexEntry, error) {
	res, err := b.Browse(ctx, connect.NewRequest(&v1.BrowsePluginsRequest{Refresh: fresh}))
	if err != nil {
		return nil, err
	}
	for _, e := range res.Msg.GetEntries() {
		if e.GetName() == name {
			return e, nil
		}
	}
	return nil, nil
}

// installSkillAsk is skill.install's question. Claude Code loads what it installs in every new
// session, in Code Foundry and outside it: a skill is read by the model, and a Claude Code
// plugin can also bring hooks and MCP servers, which run as the user outside any sandbox.
func installSkillAsk(skills SkillBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		skills.EnsureLoaded(ctx)
		e, err := skills.EntryRef(a.String("skill"), marketplace.Kind(a.String("kind")))
		if err != nil {
			return nil, unworkable("the marketplaces", skillErr(err))
		}
		args := map[string]string{"skill": e.Name, "kind": string(e.Kind), askedEntryArg.Name: entryDigest(e)}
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
