package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// plugin.install installs a plugin from a registry or a GitHub release, or links a folder. A
// folder goes one of two ways, each with what it asks:
//
//   - linked only, which starts nothing (PluginRegistryBackend.Install, installPluginAsk);
//   - linked and enabled, built and watched with --watch (PluginBackend.Dev, devPluginAsk), which
//     binds the consent to the text that was shown, and runs the build outside any sandbox.
//
// Neither turns a watch on or off unless --watch says so.

// isFolderRef reports a ref that names a folder rather than a registry's plugin or a GitHub
// repository.
func isFolderRef(ref string) bool {
	return strings.HasPrefix(ref, "/") || strings.HasPrefix(ref, "~")
}

// runsFolder reports a call of plugin.install that enables or builds a folder: the way of
// PluginBackend.Dev.
func runsFolder(a Args) bool {
	return isFolderRef(a.String("ref")) && (a.Bool("enable") || a.Has("watch") || a.Has("build"))
}

// devParams is what plugin.install with a folder that it runs gives PluginBackend.Dev: the
// folder with ~ expanded (Dev refuses one that is not absolute).
func devParams(a Args) DevPluginParams {
	path := a.String("ref")
	if abs, err := ExpandPath(path); err == nil {
		path = abs
	}
	p := DevPluginParams{Path: path, Force: a.Bool("force"), Build: a.String("build")}
	if a.Has("watch") {
		w := a.Bool("watch")
		p.Watch = &w
	}
	return p
}

// installRefused says what is wrong with the combination of plugin.install's flags.
func installRefused(a Args) error {
	switch {
	case !isFolderRef(a.String("ref")) && (a.Has("watch") || a.Has("build")):
		return InvalidArg("watch", "--watch and --build are for a folder (an absolute path or ~/...), which is built there")
	case a.Given("enable") && !a.Bool("enable") && (a.Has("watch") || a.Has("build")):
		return InvalidArg("enable", "--watch and --build run the plugin, so they go with --enable")
	}
	return nil
}

func pluginInstallCommand(r *Registry, b PluginRegistryBackend, dev PluginBackend, freshArg ArgSpec) Command {
	return Command{
		Name:      "plugin.install",
		Page:      &PageAction{Changes: []string{"command.list", "plugin.list", "plugin.logs", "settings.get"}, HTMLPages: managesPlugins, Takes: 11 * time.Minute},
		JSON:      reflect.TypeFor[pageapi.PluginInstalled](),
		NoPalette: true,
		Title:     "Install Plugin",
		Description: "Install a plugin: <name>[@<version>] from the registries, <owner>/<repo>[@vX.Y.Z] from a GitHub " +
			"release (the tarball <name>-<version>-darwin-<arch>.tar.gz, checked against the release's checksums.txt, " +
			"without which it is refused), or an absolute folder with its plugin.json, which is linked into " +
			"~/.code-foundry/plugins under the manifest's name as a dev plugin. It downloads, checks the SHA-256 and installs into " +
			"~/.code-foundry/plugins/<name>, replacing an older version (its data stays). It stays disabled until you " +
			"enable it; --enable --yes enables it at once. A dev plugin restarts within 2 s after a crash and never gives up; " +
			"with --watch the daemon builds it and restarts it on every change in its folder. Edits confined to a packaged " +
			"ui/ directory reload the pages of a running executable in place. A failed build leaves the running plugin in place. " +
			"From a terminal the CLI then follows the log of a folder it enabled (--follow=false to skip). " +
			"For a removed bundled plugin, its name restores the app version without a download." + takeoverNote,
		Category: "Plugin",
		// The Plugins page's "Add a dev plugin" opens the palette on this row, which keeps the
		// title "Develop Plugin" of the command whose way it took over; the palette asks for its folder.
		Rows: []Row{{Args: map[string]string{"enable": "true"}, Title: "Develop Plugin", NoPalette: true,
			Description: "Link a plugin folder (with its plugin.json) into ~/.code-foundry/plugins under the manifest's name and enable it, asking for consent like plugin enable."}},
		Args: []ArgSpec{
			{Name: "ref", Type: String, Required: true, Positional: true, Description: "name[@version], owner/repo[@vX.Y.Z], or /absolute/folder"},
			{Name: "enable", Type: Bool, Description: "Enable it afterwards (asks; --yes confirms in your own terminal, and a thread's call asks you)"},
			{Name: "watch", Type: Bool, Description: "With a folder: enable it, build it now and watch it for source and page changes " +
				"(kept across daemon restarts; --watch=false stops; not given: as it was)"},
			{Name: "build", Type: String, Description: "With a folder: the build command the watch runs there with your login shell (default: make build for executables, no build for frontend pages)"},
			{Name: "force", Type: Bool, Description: "Replace a dev link, reinstall the version already installed, or take the name " +
				"from a plugin of another source (deleting its secrets, data and consent and removing its threads)"},
			freshArg,
			{Name: "follow", Type: Bool, CLIOnly: true, Description: "CLI: with a folder that it enables, follow its log until interrupted (default from a terminal)"},
			consentArg,
		},
		Asks: func(ctx context.Context, uctx Context, a Args) (*request.Ask, error) {
			if err := installRefused(a); err != nil {
				return nil, err
			}
			switch {
			case !runsFolder(a):
				return installPluginAsk(b)(ctx, uctx, a)
			case dev == nil:
				return nil, errNoFolderLinks
			}
			return devPluginAsk(dev)(ctx, uctx, a)
		},
		Confirm:      "Install {ref} and enable it?",
		Consent:      true,
		ConfirmLabel: "Install",
		BindConfirm:  consentArg.Name,
		ConfirmIf: func(ctx context.Context, _ Context, a Args) bool {
			if !runsFolder(a) {
				return a.Bool("enable")
			}
			if dev == nil {
				return false
			}
			p := devParams(a)
			p.DryRun = true
			// A dry run that fails, other than by saying what is wrong, asks: the consent is not
			// given without the question.
			res, err := dev.Dev(ctx, p)
			return err != nil && !saysWhatIsWrong(err) || err == nil && res.NeedsConsent
		},
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
			if !runsFolder(a) {
				return installConsent(ctx, b, a.String("ref"), a.Bool("force"))
			}
			if dev == nil {
				return "", ""
			}
			p := devParams(a)
			p.DryRun = true
			res, err := dev.Dev(ctx, p)
			if err != nil {
				return "", ""
			}
			return res.ConsentText, ""
		},
		ConsentParts: func(ctx context.Context, _ Context, a Args, message string) *v1.PluginConsent {
			if !runsFolder(a) || dev == nil {
				return nil // a registry's plugin is asked in the generic dialog
			}
			p := devParams(a)
			p.DryRun = true
			if res, err := dev.Dev(ctx, p); err == nil && res.ConsentText == message {
				return res.Consent
			}
			return nil
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			if err := installRefused(a); err != nil {
				return Result{}, err
			}
			if runsFolder(a) {
				return linkFolder(ctx, r, dev, a)
			}
			enable := a.Bool("enable")
			res, err := b.Install(ctx, InstallPluginParams{
				Ref: a.String("ref"), Force: a.Bool("force"), Enable: enable, Consent: enable, Refresh: a.Bool("fresh"),
			})
			if t := takeoverOf(err); t != nil {
				return Result{}, takeoverConfirm("plugin.install", t, "")
			}
			if err != nil {
				return Result{}, err
			}
			return pluginInstalled(ctx, r, Result{Message: installedMessage(res, enable)}, res), nil
		},
	}
}

// linkFolder is plugin.install of a folder that it enables, and builds with --watch.
// errNoFolderLinks refuses a folder where nothing links one.
var errNoFolderLinks = connect.NewError(connect.CodeUnimplemented, errors.New("linking a plugin folder is not available"))

func linkFolder(ctx context.Context, r *Registry, dev PluginBackend, a Args) (Result, error) {
	if dev == nil {
		return Result{}, errNoFolderLinks
	}
	req := devParams(a)
	req.Consent, req.ConsentDigest = true, a.String(consentArg.Name)
	res, err := dev.Dev(ctx, req)
	if t := takeoverOf(err); t != nil {
		// The yes also enables it, so the question is the consent, which says what is deleted.
		asked, derr := dev.Dev(ctx, DevPluginParams{Path: req.Path, DryRun: true, Force: true})
		if derr != nil {
			return Result{}, derr
		}
		ask := takeoverConfirm("plugin.install", t, asked.ConsentText)
		ask.Bind = map[string]string{consentArg.Name: ConfirmDigest(ask.Message)}
		return Result{}, ask
	}
	if err != nil {
		return Result{}, err
	}
	p := res.Plugin
	msg := fmt.Sprintf("linked %s as dev plugin %s; %s", req.Path, p.GetName(), enabledMessage(p))
	if p.GetDevWatch() {
		msg += "\nwatching " + p.GetDevPath()
		if build := p.GetDevBuild().GetCommand(); build != "" {
			msg += ": build command `" + build + "`"
		} else {
			msg += ": every change reloads the pages"
		}
		msg += " (plugin logs " + p.GetName() + ")"
	}
	if ids := res.RemovedThreadIDs; len(ids) > 0 {
		msg += "\nremoved the replaced plugin's threads: " + strings.Join(ids, ", ")
	}
	return pluginChanged(ctx, r, Result{Message: msg}, p.GetName(), func(details pageapi.PluginDetails) any {
		return pageapi.PluginInstalled{Plugin: details, Changed: true, Warnings: []string{}, RemovedThreadIDs: append([]string{}, res.RemovedThreadIDs...)}
	}), nil
}
