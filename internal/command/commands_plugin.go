package command

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
)

// PluginBackend is the slice of PluginService the plugin.* commands need, in generated
// Connect signatures (see TerminalBackend for why).
type PluginBackend interface {
	List(context.Context, *connect.Request[v1.ListPluginsRequest]) (*connect.Response[v1.ListPluginsResponse], error)
	Enable(context.Context, *connect.Request[v1.EnablePluginRequest]) (*connect.Response[v1.EnablePluginResponse], error)
	Disable(context.Context, *connect.Request[v1.DisablePluginRequest]) (*connect.Response[v1.DisablePluginResponse], error)
	Restart(context.Context, *connect.Request[v1.RestartPluginRequest]) (*connect.Response[v1.RestartPluginResponse], error)
	Dev(context.Context, *connect.Request[v1.DevPluginRequest]) (*connect.Response[v1.DevPluginResponse], error)
	Reload(context.Context, *connect.Request[v1.ReloadPluginsRequest]) (*connect.Response[v1.ReloadPluginsResponse], error)
	Logs(context.Context, *connect.Request[v1.PluginLogsRequest]) (*connect.Response[v1.PluginLogsResponse], error)
	ListSecrets(context.Context, *connect.Request[v1.ListPluginSecretsRequest]) (*connect.Response[v1.ListPluginSecretsResponse], error)
	DeleteSecret(context.Context, *connect.Request[v1.DeletePluginSecretRequest]) (*connect.Response[v1.DeletePluginSecretResponse], error)
	// PluginEnvBackend backs plugin.env (commands_plugin_env.go).
	PluginEnvBackend
}

var (
	_ PluginBackend = codefoundryv1connect.PluginServiceHandler(nil)
	_ PluginBackend = codefoundryv1connect.PluginServiceClient(nil)
)

// pluginByName finds a plugin in the backend's list.
func pluginByName(ctx context.Context, b PluginBackend, name string) (*v1.Plugin, bool) {
	res, err := b.List(ctx, connect.NewRequest(&v1.ListPluginsRequest{}))
	if err != nil {
		return nil, false
	}
	for _, p := range res.Msg.GetPlugins() {
		if p.GetName() == name {
			return p, true
		}
	}
	return nil, false
}

// RegisterPlugin registers the plugin management verbs: plugin.list, plugin.enable,
// plugin.disable, plugin.restart, plugin.reload, plugin.logs, plugin.dev,
// plugin.secrets.list, plugin.secrets.delete, plugin.env and plugin.wakes. A plugin's own commands
// (plugin.<name>.<command>) come from the plugin store (Registry.ReplacePrefix).
func RegisterPlugin(r *Registry, b PluginBackend) error {
	nameArg := ArgSpec{Name: "name", Type: String, Required: true, Positional: true, Description: "Plugin name (code-foundry plugin list)"}
	followArg := ArgSpec{Name: "follow", Type: Bool, Description: "CLI: keep printing new log lines until interrupted"}
	// consentArg binds the consent to the text the prompt showed (Command.BindConfirm).
	consentArg := ArgSpec{Name: "consent-digest", Type: String, Description: "Set by the consent prompt: the digest of the " +
		"permissions you were shown; enabling refuses if the plugin asks for anything else by then (--yes alone consents to what it asks)"}
	return r.RegisterAll(
		Command{
			Name:      "plugin.list",
			NoPalette: true,
			ReadOnly:  true,
			Title:     "List Plugins",
			Description: "List the plugins in ~/.code-foundry/plugins: version, state (disabled, starting, running, crashed, " +
				"failed), whether enabling needs consent, their commands, and their surfaces with whether each is " +
				"available in the context (--context-thread, --context-project).",
			Category:     "Plugin",
			NoKeybinding: true,
			Run: func(ctx context.Context, uctx Context, _ Args) (Result, error) {
				res, err := b.List(ctx, connect.NewRequest(&v1.ListPluginsRequest{Context: UiContextToProto(uctx)}))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: formatPlugins(res.Msg.GetPlugins(), res.Msg.GetPluginsDir()), JSON: res.Msg}, nil
			},
		},
		Command{
			Name:      "plugin.enable",
			NoPalette: true,
			Title:     "Enable Plugin",
			Description: "Enable a plugin: start it and register its commands. The first time, and whenever an update asks " +
				"for more permissions, it lists what the plugin may do and asks for consent (--yes consents).",
			Category:     "Plugin",
			Args:         []ArgSpec{nameArg, consentArg},
			Confirm:      "Enable plugin {name}?",
			ConfirmLabel: "Enable",
			BindConfirm:  consentArg.Name,
			ConfirmIf: func(ctx context.Context, _ Context, a Args) bool {
				p, ok := pluginByName(ctx, b, a.String("name"))
				return ok && p.GetNeedsConsent()
			},
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) string {
				if p, ok := pluginByName(ctx, b, a.String("name")); ok {
					return p.GetConsentText()
				}
				return ""
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Enable(ctx, connect.NewRequest(&v1.EnablePluginRequest{Name: a.String("name"), Consent: true, ConsentDigest: a.String(consentArg.Name)}))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: enabledMessage(res.Msg.GetPlugin()), JSON: res.Msg}, nil
			},
		},
		Command{
			Name:        "plugin.disable",
			Page:        PageState,
			NoPalette:   true,
			Title:       "Disable Plugin",
			Description: "Stop a plugin and remove its commands. Its secrets and the consent given stay.",
			Category:    "Plugin",
			Args:        []ArgSpec{nameArg},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Disable(ctx, connect.NewRequest(&v1.DisablePluginRequest{Name: a.String("name")}))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: "disabled " + a.String("name"), JSON: res.Msg}, nil
			},
		},
		Command{
			Name:        "plugin.restart",
			Page:        PageState,
			NoPalette:   true,
			Title:       "Restart Plugin",
			Description: "Re-read a plugin's manifest and start it afresh, also after it failed.",
			Category:    "Plugin",
			Args:        []ArgSpec{nameArg},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Restart(ctx, connect.NewRequest(&v1.RestartPluginRequest{Name: a.String("name")}))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: "restarted " + a.String("name") + " (" + pluginState(res.Msg.GetPlugin().GetState()) + ")", JSON: res.Msg}, nil
			},
		},
		Command{
			Name:         "plugin.reload",
			Page:         PageState,
			Title:        "Reload Plugins",
			Description:  "Rescan ~/.code-foundry/plugins for added, changed and removed plugins.",
			Category:     "Plugin",
			NoKeybinding: true,
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				if _, err := b.Reload(ctx, connect.NewRequest(&v1.ReloadPluginsRequest{})); err != nil {
					return Result{}, err
				}
				return Result{Message: "rescanned the plugins directory"}, nil
			},
		},
		Command{
			Name:      "plugin.logs",
			NoPalette: true,
			ReadOnly:  true,
			Title:     "Show Plugin Log",
			Description: "Print the end of a plugin's log: its stderr, its log messages and the daemon's lines about it " +
				"(starts, exits, refused calls), and the log file's path. --follow keeps printing (CLI).",
			Category:     "Plugin",
			NoKeybinding: true,
			Args:         []ArgSpec{nameArg, withDefault(ArgSpec{Name: "lines", Type: Int, Description: "How many lines"}, "50"), followArg},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Logs(ctx, connect.NewRequest(&v1.PluginLogsRequest{Name: a.String("name"), Lines: int32(a.Int("lines"))}))
				if err != nil {
					return Result{}, err
				}
				if a.Bool("follow") {
					// The CLI streams the tail itself (PluginService.FollowLogs).
					return Result{JSON: res.Msg}, nil
				}
				return Result{Message: formatPluginLog(res.Msg), JSON: res.Msg}, nil
			},
		},
		Command{
			Name:      "plugin.dev",
			NoPalette: true,
			Title:     "Develop Plugin",
			Description: "Link a plugin folder (with its plugin.json) into ~/.code-foundry/plugins under the manifest's name " +
				"and enable it, asking for consent like plugin enable. A dev plugin restarts within 2 s after a crash and " +
				"never gives up. With --watch the daemon rebuilds and restarts on source changes. Edits confined to a packaged " +
				"ui/ directory reload the pages of a running executable in place. A failed build leaves the running plugin in place. " +
				"From a terminal the CLI then follows its log (--follow=false to skip).",
			Category: "Plugin",
			Args: []ArgSpec{
				{Name: "path", Type: Path, Required: true, Positional: true, Description: "The plugin's folder"},
				{Name: "watch", Type: Bool, Description: "Build now and watch for source and page changes " +
					"(kept across daemon restarts; --watch=false stops; not given: as it was)"},
				{Name: "build", Type: String, Description: "The build command the watch runs in the folder with your login shell (default: make build for executables, no build for frontend pages)"},
				{Name: "force", Type: Bool, Description: "Take the name from a plugin of another source (a link to another folder, " +
					"an installed package, which it removes, or its leftovers), deleting its secrets, data and consent and removing its threads"},
				followArg,
				consentArg,
			},
			Confirm:      "Link {path} as a dev plugin and enable it?",
			ConfirmLabel: "Enable",
			BindConfirm:  consentArg.Name,
			ConfirmIf: func(ctx context.Context, _ Context, a Args) bool {
				res, err := b.Dev(ctx, connect.NewRequest(&v1.DevPluginRequest{Path: a.Path("path"), DryRun: true, Force: a.Bool("force")}))
				return err == nil && res.Msg.GetNeedsConsent()
			},
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) string {
				res, err := b.Dev(ctx, connect.NewRequest(&v1.DevPluginRequest{Path: a.Path("path"), DryRun: true, Force: a.Bool("force")}))
				if err != nil {
					return ""
				}
				return res.Msg.GetConsentText()
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				req := &v1.DevPluginRequest{Path: a.Path("path"), Consent: true, Force: a.Bool("force"), ConsentDigest: a.String(consentArg.Name), Build: a.String("build")}
				if a.Given("watch") {
					w := a.Bool("watch")
					req.Watch = &w
				}
				res, err := b.Dev(ctx, connect.NewRequest(req))
				if err != nil {
					return Result{}, err
				}
				p := res.Msg.GetPlugin()
				msg := fmt.Sprintf("linked %s as dev plugin %s; %s", a.Path("path"), p.GetName(), enabledMessage(p))
				if p.GetDevWatch() {
					msg += "\nwatching " + p.GetDevPath()
					if build := p.GetDevBuild().GetCommand(); build != "" {
						msg += ": build command `" + build + "`"
					} else {
						msg += ": every change reloads the pages"
					}
					msg += " (plugin logs " + p.GetName() + ")"
				}
				if ids := res.Msg.GetRemovedThreadIds(); len(ids) > 0 {
					msg += "\nremoved the replaced plugin's threads: " + strings.Join(ids, ", ")
				}
				return Result{Message: msg, JSON: res.Msg}, nil
			},
		},
		Command{
			Name:         "plugin.secrets.list",
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "List Plugin Secrets",
			Description:  "List the names of the secrets a plugin keeps in the Keychain (service code-foundry-plugin), never their values.",
			Category:     "Plugin",
			NoKeybinding: true,
			Args:         []ArgSpec{nameArg},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.ListSecrets(ctx, connect.NewRequest(&v1.ListPluginSecretsRequest{Name: a.String("name")}))
				if err != nil {
					return Result{}, err
				}
				if len(res.Msg.GetSecrets()) == 0 {
					return Result{Message: "plugin " + a.String("name") + " has no secrets", JSON: res.Msg}, nil
				}
				var sb strings.Builder
				tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
				_, _ = fmt.Fprintln(tw, "KEY\tSET")
				for _, s := range res.Msg.GetSecrets() {
					_, _ = fmt.Fprintf(tw, "%s\t%s\n", s.GetKey(), s.GetUpdatedAt().AsTime().Local().Format("2006-01-02 15:04"))
				}
				_ = tw.Flush()
				return Result{Message: strings.TrimRight(sb.String(), "\n"), JSON: res.Msg}, nil
			},
		},
		Command{
			Name:         "plugin.secrets.delete",
			NoPalette:    true,
			Title:        "Delete Plugin Secret",
			Description:  "Delete one of a plugin's secrets from the Keychain.",
			Category:     "Plugin",
			Args:         []ArgSpec{nameArg, {Name: "key", Type: String, Required: true, Positional: true, Description: "Secret name (plugin secrets list)"}},
			Confirm:      "Delete secret {key} of plugin {name} from the Keychain?",
			ConfirmLabel: "Delete",
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if _, err := b.DeleteSecret(ctx, connect.NewRequest(&v1.DeletePluginSecretRequest{Name: a.String("name"), Key: a.String("key")})); err != nil {
					return Result{}, err
				}
				return Result{Message: "deleted secret " + a.String("key") + " of plugin " + a.String("name")}, nil
			},
		},
		pluginEnvCmd(b),
		pluginWakesCmd(b),
	)
}

// pluginState is a plugin's state in a word ("running"), "unknown" when unspecified.
func pluginState(s v1.PluginState) string {
	w := strings.ToLower(strings.TrimPrefix(s.String(), "PLUGIN_STATE_"))
	if w == "unspecified" {
		return "unknown"
	}
	return w
}

func enabledMessage(p *v1.Plugin) string {
	msg := fmt.Sprintf("enabled %s %s (%s)", p.GetName(), p.GetVersion(), pluginState(p.GetState()))
	if n := len(p.GetCommands()); n > 0 {
		names := make([]string, n)
		for i, c := range p.GetCommands() {
			names[i] = strings.ReplaceAll(c.GetName(), ".", " ")
		}
		msg += "\ncommands: code-foundry " + strings.Join(names, ", code-foundry ")
	}
	return msg
}

// permissionSummary is a short list of what a plugin asks for.
func permissionSummary(p *v1.PluginPermissions) string {
	var out []string
	if len(p.GetCapabilities()) > 0 {
		out = append(out, strings.Join(p.GetCapabilities(), ", "))
	}
	if len(p.GetCommands()) > 0 {
		out = append(out, "commands("+strings.Join(p.GetCommands(), ",")+")")
	}
	if len(p.GetEvents()) > 0 {
		out = append(out, "events("+strings.Join(p.GetEvents(), ",")+")")
	}
	for _, f := range []struct {
		on   bool
		name string
	}{{p.GetThreadStatus(), "threadStatus"}, {p.GetSessionEnv(), "sessionEnv"}, {p.GetSecrets(), "secrets"},
		{p.GetThreads(), "threads"}, {p.GetTerminals(), "terminals"}, {p.GetApi(), "api"}, {p.GetNotifications(), "notifications"}} {
		if f.on {
			out = append(out, f.name)
		}
	}
	if len(out) == 0 {
		return "-"
	}
	return strings.Join(out, " ")
}

// formatPlugins is plugin.list's table; with none, where to put one: dir, the daemon's
// plugins folder (paths.Plugins, under CODE_FOUNDRY_HOME), "~" for the home directory.
func formatPlugins(ps []*v1.Plugin, dir string) string {
	if len(ps) == 0 {
		where := "the plugins folder"
		if dir != "" {
			where = tildePath(filepath.Clean(dir)) + "/<name>"
		}
		return "no plugins (put one in " + where + ", or: code-foundry plugin dev <folder>)"
	}
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "NAME\tVERSION\tSTATE\tPERMISSIONS\tCOMMANDS\tSURFACES\tWAKES\tNOTE")
	for _, p := range ps {
		state := pluginState(p.GetState())
		switch {
		case p.GetDevWatch():
			state += " (dev, watching)"
		case p.GetDev():
			state += " (dev)"
		}
		note := ""
		if p.GetState() == v1.PluginState_PLUGIN_STATE_CRASHED || p.GetState() == v1.PluginState_PLUGIN_STATE_FAILED {
			note = p.GetLastError()
		}
		if b := p.GetDevBuild(); p.GetDevWatch() && b.GetState() == v1.PluginDevBuildState_PLUGIN_DEV_BUILD_STATE_FAILED && note == "" {
			note = fmt.Sprintf("build failed (exit %d): code-foundry plugin logs %s", b.GetExitCode(), p.GetName())
		}
		switch {
		case p.GetDisabledReason() != "":
			note = p.GetDisabledReason()
		case !p.GetEnabled() && p.GetNeedsConsent() && note == "":
			note = "new: code-foundry plugin enable " + p.GetName()
		case p.GetState() == v1.PluginState_PLUGIN_STATE_CRASHED && p.GetNextRestartAt() != nil:
			note = fmt.Sprintf("%s (restart %d)", note, p.GetRestarts())
		case p.GetUpdateAvailable() && note == "":
			note = p.GetUpdateVersion() + " available: code-foundry plugin update " + p.GetName()
		case p.GetHeldUpdate() != nil && note == "":
			h := p.GetHeldUpdate()
			note = h.GetVersion() + " needs Code Foundry " + h.GetMinHostVersion() + " (this is " + h.GetHostVersion() + ")"
		case note == "" && len(p.GetIssues()) > 0:
			note = p.GetIssues()[0]
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%d\t%s\t%s\t%s\n", p.GetName(), p.GetVersion(), state,
			permissionSummary(p.GetPermissions()), len(p.GetCommands()), surfaceSummary(p.GetSurfaces()), wakeSummary(p.GetWakes()), note)
	}
	_ = tw.Flush()
	return strings.TrimRight(sb.String(), "\n")
}

// surfaceSummary lists surfaces with their availability in the listed context:
// "demo(on) checks(unknown) logs(off)"; unknown while its when clause waits on a fact
// not known yet (a pull request's checks), so an agent polls instead of giving up.
func surfaceSummary(ss []*v1.PluginSurface) string {
	if len(ss) == 0 {
		return "-"
	}
	out := make([]string, len(ss))
	for i, s := range ss {
		on := "off"
		switch {
		case s.GetAvailable():
			on = "on"
		case s.GetUnknown():
			on = "unknown"
		}
		out[i] = s.GetId() + "(" + on + ")"
	}
	return strings.Join(out, " ")
}

// wakeSummary names a plugin's wake sources ("tick checks-done"; plugin wakes has more).
func wakeSummary(ws []*v1.PluginWake) string {
	if len(ws) == 0 {
		return "-"
	}
	out := make([]string, len(ws))
	for i, w := range ws {
		out[i] = w.GetName()
	}
	return strings.Join(out, " ")
}

// FormatPluginLogLine is one log line as the CLI prints it.
func FormatPluginLogLine(l *v1.PluginLogLine) string {
	tag := l.GetSource()
	if l.GetLevel() != "" {
		tag += " " + l.GetLevel()
	}
	return fmt.Sprintf("%s %-10s %s", l.GetTime().AsTime().Local().Format("15:04:05.000"), tag, l.GetText())
}

func formatPluginLog(res *v1.PluginLogsResponse) string {
	var sb strings.Builder
	for _, l := range res.GetLines() {
		sb.WriteString(FormatPluginLogLine(l) + "\n")
	}
	if len(res.GetLines()) == 0 {
		sb.WriteString("(nothing logged yet)\n")
	}
	sb.WriteString("log file: " + res.GetPath())
	return sb.String()
}

// tildePath is p with the home directory as "~".
func tildePath(p string) string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return p
	}
	if p == home {
		return "~"
	}
	if rest, ok := strings.CutPrefix(p, strings.TrimSuffix(home, "/")+"/"); ok {
		return "~/" + rest
	}
	return p
}
