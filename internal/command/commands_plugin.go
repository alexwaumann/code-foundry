package command

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// DevPluginParams is what Plugin.Dev takes.
type DevPluginParams struct {
	// An absolute folder with a plugin.json, under the home directory.
	Path    string
	Consent bool
	DryRun  bool
	// Take the name from a plugin of another source (a link to another folder, an
	// installed package's leftovers): its secrets, data and consent are deleted first.
	Force bool
	// With consent: as EnablePluginParams.ConsentDigest, over the dry run's ConsentText.
	ConsentDigest string
	// Set: turn the watch on (build and restart on every change; a failed first build is
	// an error with its last lines) or off. Unset leaves it as it is.
	Watch *bool
	// The build command the watch runs ("" keeps the one it has, else "make build").
	Build string
}

// DevPluginResult is what Plugin.Dev gives.
type DevPluginResult struct {
	Plugin       *v1.Plugin
	NeedsConsent bool
	ConsentText  string
	// Force took the name from a plugin of another source: the ids of its threads, removed.
	RemovedThreadIDs []string
}

// EnablePluginResult is what Plugin.Enable gives.
type EnablePluginResult struct {
	Plugin *v1.Plugin
	// Nothing was enabled: show ConsentText and call again with consent.
	NeedsConsent bool
	ConsentText  string
}

// PluginBackend is what the plugin.* commands need of internal/api's Plugin.
type PluginBackend interface {
	List(context.Context, *connect.Request[v1.ListPluginsRequest]) (*connect.Response[v1.ListPluginsResponse], error)
	Enable(ctx context.Context, name string, consent bool, consentDigest string) (*EnablePluginResult, error)
	Disable(ctx context.Context, name string) (*v1.Plugin, error)
	Restart(ctx context.Context, name string) (*v1.Plugin, error)
	SetSkill(ctx context.Context, name, skillName string, enabled bool) (*v1.Plugin, error)
	Dev(context.Context, DevPluginParams) (*DevPluginResult, error)
	Reload(context.Context) error
	Logs(context.Context, *connect.Request[v1.PluginLogsRequest]) (*connect.Response[v1.PluginLogsResponse], error)
	ListSecrets(context.Context, *connect.Request[v1.ListPluginSecretsRequest]) (*connect.Response[v1.ListPluginSecretsResponse], error)
	DeleteSecret(ctx context.Context, name, key string) error
}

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
// plugin.secrets.list, plugin.secrets.delete, plugin.environment, plugin.wakes and
// plugin.skills.enable|disable. A plugin's own commands
// (plugin.<name>.<command>) come from the plugin store (Registry.ReplacePrefix).
func RegisterPlugin(r *Registry, b PluginBackend) error {
	nameArg := ArgSpec{Name: "name", Type: String, Required: true, Positional: true, Description: "Plugin name (code-foundry plugin list)"}
	followArg := ArgSpec{Name: "follow", Type: Bool, CLIOnly: true, Description: "CLI: keep printing new log lines until interrupted (text, so not with --json)"}
	// consentArg binds the consent to the text the prompt showed (Command.BindConfirm).
	consentArg := ArgSpec{Name: "consent-digest", Type: String, Internal: ForQuestion, Description: "The digest of the text the user was " +
		"shown: enabling refuses if the plugin is another one by then. --yes alone consents to it as it is"}
	return r.RegisterAll(needs(b,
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
			JSON:         reflect.TypeFor[pageapi.Plugins](),
			Run: func(ctx context.Context, uctx Context, _ Args) (Result, error) {
				res, err := b.List(ctx, connect.NewRequest(&v1.ListPluginsRequest{Context: UiContextToProto(uctx)}))
				if err != nil {
					return Result{}, err
				}
				list, err := readOperation[pageapi.Plugins](ctx, r, "plugin.list", nil)
				if err != nil {
					return Result{}, err
				}
				return Result{Message: formatPlugins(res.Msg.GetPlugins(), res.Msg.GetPluginsDir()), JSON: list}, nil
			},
		},
		Command{
			Name:      "plugin.enable",
			JSON:      pluginJSON,
			NoPalette: true,
			Title:     "Enable Plugin",
			Description: "Enable a plugin: start it and register its commands. The first time it says where the " +
				"plugin comes from and whether it runs programs as you, and asks for consent (--yes consents). Updates never ask again.",
			Category:     "Plugin",
			Args:         []ArgSpec{nameArg, consentArg},
			Asks:         enablePluginAsk(b),
			Confirm:      "Enable plugin {name}?",
			Consent:      true,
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
				res, err := b.Enable(ctx, a.String("name"), true, a.String(consentArg.Name))
				if err != nil {
					return Result{}, err
				}
				return pluginResult(ctx, r, enabledMessage(res.Plugin), a.String("name"))
			},
		},
		Command{
			Name:        "plugin.disable",
			JSON:        pluginJSON,
			NoPalette:   true,
			Title:       "Disable Plugin",
			Description: "Stop a plugin and remove its commands. Its secrets and the consent given stay.",
			Category:    "Plugin",
			Args:        []ArgSpec{nameArg},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if _, err := b.Disable(ctx, a.String("name")); err != nil {
					return Result{}, err
				}
				return pluginResult(ctx, r, "disabled "+a.String("name"), a.String("name"))
			},
		},
		Command{
			Name:        "plugin.restart",
			JSON:        pluginJSON,
			NoPalette:   true,
			Title:       "Restart Plugin",
			Description: "Re-read a plugin's manifest and start it afresh, also after it failed.",
			Category:    "Plugin",
			Args:        []ArgSpec{nameArg},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Restart(ctx, a.String("name"))
				if err != nil {
					return Result{}, err
				}
				return pluginResult(ctx, r, "restarted "+a.String("name")+" ("+pluginState(res.GetState())+")", a.String("name"))
			},
		},
		Command{
			Name:         "plugin.reload",
			JSON:         NoJSON,
			Title:        "Reload Plugins",
			Description:  "Rescan ~/.code-foundry/plugins for added, changed and removed plugins.",
			Category:     "Plugin",
			NoKeybinding: true,
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				if err := b.Reload(ctx); err != nil {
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
				"(starts, exits, refused calls), and the log file's path. --before reads further back, --after on; --follow keeps printing (CLI).",
			Category:     "Plugin",
			NoKeybinding: true,
			JSON:         reflect.TypeFor[pageapi.PluginLog](),
			Args: []ArgSpec{
				nameArg,
				withDefault(ArgSpec{Name: "limit", Type: Int, Description: "How many lines, 1000 at most"}, "200"),
				{Name: "before", Type: String, Description: "The before of an earlier --json: the lines before those"},
				{Name: "after", Type: String, Description: "The after of an earlier --json: the lines after those"},
				followArg,
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				// The read's limit is 1 at least, and a page that gives 0 is refused: so is the flag.
				if a.Int("limit") < 1 {
					return Result{}, InvalidArg("limit", "limit is 1 to 1000, not %d", a.Int("limit"))
				}
				// Following prints the newest lines on, so it cannot start from a cursor.
				if a.Bool("follow") && (a.String("before") != "" || a.String("after") != "") {
					return Result{}, InvalidArg("follow", "--follow prints the newest lines and goes on: give it without --before or --after")
				}
				log, err := readOperation[pageapi.PluginLog](ctx, r, "plugin.logs", pageapi.PluginLogsArgs{
					Name: a.String("name"), Limit: a.Int("limit"), Before: a.String("before"), After: a.String("after"),
				})
				if err != nil {
					return Result{}, err
				}
				if a.Bool("follow") {
					// The CLI streams the tail itself (PluginService.FollowLogs).
					return Result{JSON: log}, nil
				}
				return Result{Message: formatPluginLog(log), JSON: log}, nil
			},
		},
		Command{
			Name:      "plugin.dev",
			JSON:      reflect.TypeFor[DevPlugin](),
			NoPalette: true,
			Title:     "Develop Plugin",
			Description: "Link a plugin folder (with its plugin.json) into ~/.code-foundry/plugins under the manifest's name " +
				"and enable it, asking for consent like plugin enable. A dev plugin restarts within 2 s after a crash and " +
				"never gives up. With --watch the daemon rebuilds and restarts on source changes. Edits confined to a packaged " +
				"ui/ directory reload the pages of a running executable in place. A failed build leaves the running plugin in place. " +
				"From a terminal the CLI then follows its log (--follow=false to skip)." + takeoverNote,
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
			Asks:         devPluginAsk(b),
			Confirm:      "Link {path} as a dev plugin and enable it?",
			Consent:      true,
			ConfirmLabel: "Enable",
			BindConfirm:  consentArg.Name,
			ConfirmIf: func(ctx context.Context, _ Context, a Args) bool {
				res, err := b.Dev(ctx, DevPluginParams{Path: a.Path("path"), DryRun: true, Force: a.Bool("force")})
				return err == nil && res.NeedsConsent
			},
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) string {
				res, err := b.Dev(ctx, DevPluginParams{Path: a.Path("path"), DryRun: true, Force: a.Bool("force")})
				if err != nil {
					return ""
				}
				return res.ConsentText
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				req := DevPluginParams{Path: a.Path("path"), Consent: true, Force: a.Bool("force"), ConsentDigest: a.String(consentArg.Name), Build: a.String("build")}
				if a.Given("watch") {
					w := a.Bool("watch")
					req.Watch = &w
				}
				res, err := b.Dev(ctx, req)
				if t := takeoverOf(err); t != nil {
					// The yes also enables it, so the question is the consent, which says what is deleted.
					asked, derr := b.Dev(ctx, DevPluginParams{Path: req.Path, DryRun: true, Force: true})
					if derr != nil {
						return Result{}, derr
					}
					ask := takeoverConfirm("plugin.dev", t, asked.ConsentText)
					ask.Bind = map[string]string{consentArg.Name: ConfirmDigest(ask.Message)}
					return Result{}, ask
				}
				if err != nil {
					return Result{}, err
				}
				p := res.Plugin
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
				if ids := res.RemovedThreadIDs; len(ids) > 0 {
					msg += "\nremoved the replaced plugin's threads: " + strings.Join(ids, ", ")
				}
				return changed(ctx, r, Result{Message: msg}, "plugin.get", pageapi.PluginArgs{Name: p.GetName()}, func(details pageapi.PluginDetails) any {
					return DevPlugin{Plugin: details, RemovedThreadIDs: append([]string{}, res.RemovedThreadIDs...)}
				}), nil
			},
		},
		Command{
			Name:         "plugin.secrets.list",
			JSON:         reflect.TypeFor[PluginSecretList](),
			NoPalette:    true,
			NoIndex:      true,
			ReadOnly:     true,
			Title:        "List Plugin Secrets",
			Description:  "List the names of the secrets a plugin keeps in the Keychain (service code-foundry-plugin), never their values. Only for the app or a CLI outside a thread.",
			Category:     "Plugin",
			NoKeybinding: true,
			Args:         []ArgSpec{nameArg},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if err := secretsAccess(uctx); err != nil {
					return Result{}, err
				}
				res, err := b.ListSecrets(ctx, connect.NewRequest(&v1.ListPluginSecretsRequest{Name: a.String("name")}))
				if err != nil {
					return Result{}, err
				}
				secrets := []PluginSecret{}
				for _, s := range res.Msg.GetSecrets() {
					secrets = append(secrets, PluginSecret{Key: s.GetKey(), UpdatedAt: s.GetUpdatedAt().AsTime()})
				}
				if len(secrets) == 0 {
					return Result{Message: "plugin " + a.String("name") + " has no secrets", JSON: PluginSecretList{Items: secrets}}, nil
				}
				var sb strings.Builder
				tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
				_, _ = fmt.Fprintln(tw, "KEY\tSET")
				for _, s := range res.Msg.GetSecrets() {
					_, _ = fmt.Fprintf(tw, "%s\t%s\n", s.GetKey(), s.GetUpdatedAt().AsTime().Local().Format("2006-01-02 15:04"))
				}
				_ = tw.Flush()
				return Result{Message: strings.TrimRight(sb.String(), "\n"), JSON: PluginSecretList{Items: secrets}}, nil
			},
		},
		Command{
			Name:         "plugin.secrets.delete",
			JSON:         NoJSON,
			NoPalette:    true,
			NoIndex:      true,
			Title:        "Delete Plugin Secret",
			Description:  "Delete one of a plugin's secrets from the Keychain. Only for the app or a CLI outside a thread.",
			Category:     "Plugin",
			Args:         []ArgSpec{nameArg, {Name: "key", Type: String, Required: true, Positional: true, Description: "Secret name (plugin secrets list)"}},
			Confirm:      "Delete secret {key} of plugin {name} from the Keychain?",
			ConfirmLabel: "Delete",
			// Who may not is told so, not asked: Run refuses.
			ConfirmIf: func(_ context.Context, uctx Context, _ Args) bool { return uctx.ByUser() },
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if err := secretsAccess(uctx); err != nil {
					return Result{}, err
				}
				if err := b.DeleteSecret(ctx, a.String("name"), a.String("key")); err != nil {
					return Result{}, err
				}
				return Result{Message: "deleted secret " + a.String("key") + " of plugin " + a.String("name")}, nil
			},
		},
		pluginEnvCmd(r),
		pluginWakesCmd(r),
		pluginSkillCmd(r, b, true),
		pluginSkillCmd(r, b, false),
	)...)
}

// secretsAccess refuses everybody but the user a plugin's secrets, by name too: they are what the
// user gave to that plugin.
func secretsAccess(uctx Context) error {
	if !uctx.ByUser() {
		return connect.NewError(connect.CodePermissionDenied, errors.New("only the user can see or delete a plugin's secrets"))
	}
	return nil
}

// DevPlugin is plugin.dev's JSON: the plugin as plugin.get has it, and the threads of the one it
// replaced, which went with it.
type DevPlugin struct {
	Plugin           pageapi.PluginDetails `json:"plugin"`
	RemovedThreadIDs []string              `json:"removedThreadIds" doc:"The threads of the plugin it replaced (--force), which were removed."`
}

// PluginSecretList is plugin.secrets.list's --json.
type PluginSecretList struct {
	Items []PluginSecret `json:"items"`
}

// PluginSecret is one of a plugin's secrets, without its value.
type PluginSecret struct {
	Key       string    `json:"key"`
	UpdatedAt time.Time `json:"updatedAt,omitzero"`
}

// pluginResult is a change to plugin name: msg, and the plugin as plugin.get has it now.
func pluginResult(ctx context.Context, r *Registry, msg, name string) (Result, error) {
	return changed[pageapi.PluginDetails](ctx, r, Result{Message: msg}, "plugin.get", pageapi.PluginArgs{Name: name}, nil), nil
}

// pluginJSON is the --json of a verb that changes one plugin.
var pluginJSON = reflect.TypeFor[pageapi.PluginDetails]()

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
	_, _ = fmt.Fprintln(tw, "NAME\tVERSION\tSTATE\tCOMMANDS\tSURFACES\tWAKES\tNOTE")
	for _, p := range ps {
		state := pluginState(p.GetState())
		switch {
		case p.GetDevWatch():
			state += " (dev, watching)"
		case p.GetDev():
			state += " (dev)"
		}
		note := ""
		switch p.GetState() {
		case v1.PluginState_PLUGIN_STATE_CRASHED, v1.PluginState_PLUGIN_STATE_FAILED, v1.PluginState_PLUGIN_STATE_INCOMPATIBLE:
			note = p.GetLastError()
		}
		if b := p.GetDevBuild(); p.GetDevWatch() && b.GetState() == v1.PluginDevBuildState_PLUGIN_DEV_BUILD_STATE_FAILED && note == "" {
			note = fmt.Sprintf("build failed (exit %d): code-foundry plugin logs %s", b.GetExitCode(), p.GetName())
		}
		switch {
		case !p.GetEnabled() && p.GetNeedsConsent() && note == "":
			note = "new: code-foundry plugin enable " + p.GetName()
		case p.GetState() == v1.PluginState_PLUGIN_STATE_CRASHED && p.GetNextRestartAt() != nil:
			note = fmt.Sprintf("%s (restart %d)", note, p.GetRestarts())
		case p.GetState() == v1.PluginState_PLUGIN_STATE_INCOMPATIBLE && p.GetUpdateAvailable():
			note += ": code-foundry plugin update " + p.GetName()
		case p.GetUpdateAvailable() && note == "":
			note = p.GetUpdateVersion() + " available: code-foundry plugin update " + p.GetName()
		case p.GetHeldUpdate() != nil && note == "":
			h := p.GetHeldUpdate()
			note = h.GetVersion() + " needs " + hostWords(h.GetMinHostVersion()) + " (this is " + h.GetHostVersion() + ")"
		case note == "" && len(p.GetIssues()) > 0:
			note = p.GetIssues()[0]
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%d\t%s\t%s\t%s\n", p.GetName(), p.GetVersion(), state,
			len(p.GetCommands()), surfaceSummary(p.GetSurfaces()), wakeSummary(p.GetWakes()), note)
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

func formatPluginLog(log pageapi.PluginLog) string {
	var sb strings.Builder
	if log.Before != "" {
		sb.WriteString("(earlier lines: --before " + log.Before + ")\n")
	}
	for _, l := range log.Items {
		tag := string(l.Source)
		if l.Level != "" {
			tag += " " + string(l.Level)
		}
		fmt.Fprintf(&sb, "%s %-10s %s\n", l.CreatedAt.Local().Format("15:04:05.000"), tag, l.Text)
	}
	if len(log.Items) == 0 {
		sb.WriteString("(nothing logged yet)\n")
	}
	if log.After != "" {
		sb.WriteString("(later lines: --after " + log.After + ")\n")
	}
	sb.WriteString("log file: " + log.Path)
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
