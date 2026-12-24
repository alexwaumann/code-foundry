package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"text/tabwriter"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// PluginInstalled is plugin.install's JSON.
type PluginInstalled struct {
	Plugin           pageapi.PluginDetails `json:"plugin" doc:"As plugin.get has it now. needsConsent: it was not enabled, since the user has not agreed to it yet."`
	PreviousVersion  string                `json:"previousVersion,omitempty" doc:"The version it replaced."`
	Changed          bool                  `json:"changed" doc:"False when that version was installed already and nothing was done."`
	Warnings         []string              `json:"warnings" doc:"Such as a download that could not be checked, or what is wrong with its manifest."`
	RemovedThreadIDs []string              `json:"removedThreadIds" doc:"With --force, the threads of the plugin of another source whose name it took, which were removed."`
}

// PluginUpdateList is plugin.update's --json.
type PluginUpdateList struct {
	Items []PluginUpdateOutcome `json:"items" doc:"Each plugin that has a newer version, also one that is not offered or was not installed."`
}

// PluginUpdateOutcome is one plugin in plugin.update's JSON.
type PluginUpdateOutcome struct {
	Name           string                  `json:"name"`
	CurrentVersion string                  `json:"currentVersion"`
	Version        string                  `json:"version" doc:"The newer version."`
	Registry       string                  `json:"registry"`
	Updated        bool                    `json:"updated" doc:"It was installed. False with --check, and when it failed."`
	Error          string                  `json:"error,omitempty" doc:"Why the update failed."`
	InstalledFrom  string                  `json:"installedFrom,omitempty" doc:"It is not offered, since the plugin was installed from here and not from registry. plugin install --force switches."`
	NeedsHost      *pageapi.PluginHostNeed `json:"needsHost,omitempty" doc:"It is not offered, since this Code Foundry is too old for it."`
}

// PluginUninstalled is plugin.uninstall's JSON.
type PluginUninstalled struct {
	Name             string   `json:"name"`
	Removed          string   `json:"removed,omitempty" doc:"The package or dev link that it deleted."`
	RemovedThreadIDs []string `json:"removedThreadIds"`
	Purged           []string `json:"purged" doc:"With --purge, what else it deleted: its data, secrets, logs and consent."`
}

// pluginInstalled is out, plugin.install's result for res, with its JSON: the plugin read as
// plugin.get has it (changed).
func pluginInstalled(ctx context.Context, r *Registry, out Result, res *InstallPluginResult) Result {
	return changed(ctx, r, out, "plugin.get", pageapi.PluginArgs{Name: res.Plugin.GetName()}, func(p pageapi.PluginDetails) any {
		return PluginInstalled{
			Plugin: p, PreviousVersion: res.PreviousVersion, Changed: res.Changed,
			Warnings: res.Warnings, RemovedThreadIDs: res.RemovedThreadIDs,
		}
	})
}

// pluginUpdates is plugin.update's JSON.
func pluginUpdates(ups []PluginUpdate) []PluginUpdateOutcome {
	out := make([]PluginUpdateOutcome, 0, len(ups))
	for _, u := range ups {
		o := PluginUpdateOutcome{
			Name: u.Name, CurrentVersion: u.CurrentVersion, Version: u.Version, Registry: u.Registry,
			Updated: u.Updated, Error: u.Error, InstalledFrom: u.InstalledFrom,
		}
		if u.HostVersion != "" {
			o.NeedsHost = &pageapi.PluginHostNeed{Version: u.Version, MinHostVersion: u.NeedsHost, HostVersion: u.HostVersion}
		}
		out = append(out, o)
	}
	return out
}

// plugin.browse, plugin.install, plugin.update and plugin.uninstall: the plugin
// registries (the plugins.registries setting) and installing from them, from a
// GitHub release, or from a folder.

// UninstallPluginResult is what Plugin.Uninstall gives.
type UninstallPluginResult struct {
	// The package directory or dev link removed; empty when there was none.
	Removed string
	// What purge deleted, in words.
	Purged []string
	// The ids of the plugin's threads, removed (as thread.remove removes a thread).
	RemovedThreadIDs []string
}

// InstallPluginParams is what Plugin.Install takes.
type InstallPluginParams struct {
	// A registry plugin name[@version]; owner/repo[@vX.Y.Z] for a GitHub release (its
	// tarball found by the name <plugin>-<version>-darwin-<arch>.tar.gz, checked against
	// the release's checksums.txt when it has one); or an absolute folder (or ~/...) with a
	// plugin.json, linked like Dev.
	Ref string
	// Replace a dev link with the package (or a package with a link), or reinstall the
	// version already installed.
	Force bool
	// Enable it afterwards; consent is the user's. Without consent a plugin
	// that needs it stays disabled and the result says so.
	Enable  bool
	Consent bool
	// Read the registries again instead of their cached indexes.
	Refresh bool
}

// InstallPluginResult is what Plugin.Install gives.
type InstallPluginResult struct {
	Plugin *v1.Plugin
	// registry, github, path or bundled; source as PluginInstall.source.
	Kind    string
	Source  string
	Version string
	// The version replaced; empty for a new install.
	PreviousVersion string
	// False when that version was installed already and nothing was done.
	Changed bool
	// An unverified download, manifest warnings.
	Warnings []string
	// Enable was asked, but the plugin needs consent first: show ConsentText.
	NeedsConsent bool
	ConsentText  string
	// Force took the name from a plugin of another source: the ids of its threads, removed.
	RemovedThreadIDs []string
}

// PluginUpdate is one plugin's update, offered or done.
type PluginUpdate struct {
	Name, CurrentVersion, Version, Registry string
	Updated                                 bool
	// Error is why it failed (the others still ran).
	Error string
	// InstalledFrom is set when this is no update: Registry lists Version, newer, but the plugin
	// was installed from there, so it is not offered and not installed (`plugin install <name>
	// --force` switches source).
	InstalledFrom string
	// HostVersion is set when this is no update either: Version needs a newer Code Foundry than
	// this one, which is HostVersion (no leading v). Not offered, not installed. NeedsHost is the
	// oldest one that runs it, when its author said which.
	NeedsHost, HostVersion string
}

// PluginRegistryBackend is what the registry verbs need of internal/api's Plugin.
type PluginRegistryBackend interface {
	Browse(context.Context, *connect.Request[v1.BrowsePluginsRequest]) (*connect.Response[v1.BrowsePluginsResponse], error)
	Install(context.Context, InstallPluginParams) (*InstallPluginResult, error)
	Update(ctx context.Context, name string, check, refresh bool) ([]PluginUpdate, error)
	Uninstall(ctx context.Context, name string, purge bool) (*UninstallPluginResult, error)
}

// PluginThreadLister is ThreadService.List: plugin.uninstall's confirm counts the
// threads it removes.
type PluginThreadLister interface {
	List(context.Context, *connect.Request[v1.ListThreadsRequest]) (*connect.Response[v1.ListThreadsResponse], error)
}

// PluginCopyBackend writes a fresh editable package on the daemon host.
type PluginCopyBackend interface {
	// CopyBundled copies bundled plugin name to a new plugin as (default my-<name>) in parent
	// and gives the copy's name.
	CopyBundled(ctx context.Context, name, as, parent string) (string, error)
}

// RegisterPluginRegistry registers plugin.copy, plugin.browse, plugin.install, plugin.update and
// plugin.uninstall. threads (may be nil) counts a plugin's threads for the uninstall
// confirm.
func RegisterPluginRegistry(r *Registry, b PluginRegistryBackend, threads PluginThreadLister) error {
	refreshArg := ArgSpec{Name: "refresh", Type: Bool, CLIOnly: true, Description: "Read the registries again instead of their cached indexes (kept 1 hour)"}
	return r.RegisterAll(needs(b,
		Command{
			Name: "plugin.copy", JSON: pluginJSON, Title: "Create Editable Copy", Category: "Plugin", NoPalette: true, NoKeybinding: true,
			Description: "Copy a bundled plugin to a new folder and link it as a disabled dev plugin. The copy has its own preferences and data.",
			Args: []ArgSpec{
				{Name: "name", Type: String, Positional: true, Required: true, Description: "Bundled plugin name"},
				{Name: "as", Type: String, Description: "New plugin name (default my-<name>)"},
				{Name: "dir", Type: Path, Description: "Existing parent folder inside your home directory (default home)"},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				backend, ok := b.(PluginCopyBackend)
				if !ok {
					return Result{}, Failed(errors.New("copying plugins is unavailable"))
				}
				name, err := backend.CopyBundled(ctx, a.String("name"), a.String("as"), a.String("dir"))
				if err != nil {
					return Result{}, err
				}
				p, err := readOperation[pageapi.PluginDetails](ctx, r, "plugin.get", pageapi.PluginArgs{Name: name})
				if err != nil {
					return readFailed(Result{Message: fmt.Sprintf("Created %s. Review access with code-foundry plugin enable %s", name, name)}, "plugin.get", err), nil
				}
				return Result{Message: fmt.Sprintf("Created %s in %s. Review access with code-foundry plugin enable %s", p.Name, p.Dir, p.Name), JSON: p}, nil
			},
		},
		Command{
			Name:      "plugin.browse",
			NoPalette: true,
			Title:     "Browse Plugins",
			Description: "List the plugins the registries offer (settings plugins.registries; the first registry listing a " +
				"name wins): version, what is installed, and each registry's state.",
			Category:     "Plugin",
			NoKeybinding: true,
			JSON:         reflect.TypeFor[pageapi.PluginCatalog](),
			Args:         []ArgSpec{refreshArg},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Browse(ctx, connect.NewRequest(&v1.BrowsePluginsRequest{Refresh: a.Bool("refresh")}))
				if err != nil {
					return Result{}, err
				}
				// After the call above, which read the registries again if asked to.
				cat, err := readOperation[pageapi.PluginCatalog](ctx, r, "plugin.browse", nil)
				if err != nil {
					return Result{}, err
				}
				return Result{Message: formatBrowse(res.Msg), JSON: cat}, nil
			},
		},
		Command{
			Name:      "plugin.install",
			JSON:      reflect.TypeFor[PluginInstalled](),
			NoPalette: true,
			Title:     "Install Plugin",
			Description: "Install a plugin: <name>[@<version>] from the registries, <owner>/<repo>[@vX.Y.Z] from a GitHub " +
				"release (the tarball <name>-<version>-darwin-<arch>.tar.gz, checked against the release's checksums.txt, " +
				"without which it is refused), " +
				"or an absolute folder, linked like plugin dev. It downloads, checks the SHA-256 and installs into " +
				"~/.code-foundry/plugins/<name>, replacing an older version (its data stays). It stays disabled until you " +
				"enable it; --enable --yes enables it at once. " +
				"For a removed bundled plugin, its name restores the app version without a download." + takeoverNote,
			Category: "Plugin",
			Args: []ArgSpec{
				{Name: "ref", Type: String, Required: true, Positional: true, Description: "name[@version], owner/repo[@vX.Y.Z], or /absolute/folder"},
				{Name: "enable", Type: Bool, Description: "Enable it afterwards (asks; --yes confirms)"},
				{Name: "force", Type: Bool, Description: "Replace a dev link, reinstall the version already installed, or take the name " +
					"from a plugin of another source (deleting its secrets, data and consent and removing its threads)"},
				refreshArg,
			},
			Asks:         installPluginAsk(b),
			Confirm:      "Install {ref} and enable it?",
			Consent:      true,
			ConfirmLabel: "Install",
			ConfirmIf:    func(_ context.Context, _ Context, a Args) bool { return a.Bool("enable") },
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) string {
				return installConsent(ctx, b, a.String("ref"), a.Bool("force"))
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				enable := a.Bool("enable")
				res, err := b.Install(ctx, InstallPluginParams{
					Ref: a.String("ref"), Force: a.Bool("force"), Enable: enable, Consent: enable, Refresh: a.Bool("refresh"),
				})
				if t := takeoverOf(err); t != nil {
					return Result{}, takeoverConfirm("plugin.install", t, "")
				}
				if err != nil {
					return Result{}, err
				}
				return pluginInstalled(ctx, r, Result{Message: installedMessage(res, enable)}, res), nil
			},
		},
		Command{
			Name:  "plugin.update",
			JSON:  reflect.TypeFor[PluginUpdateList](),
			Title: "Update Plugins",
			Description: "Install the newer versions the registries list, of one plugin or of every installed plugin; " +
				"--check only lists them. A plugin updates only from the source it was installed from: its registry, or for " +
				"<owner>/<repo> a registry entry of that repository, else the repository's latest release. Another source's " +
				"newer version is listed as not offered (plugin install --force switches). An enabled plugin stays enabled. " +
				"Dev plugins are never updated.",
			Category: "Plugin",
			Args: []ArgSpec{
				{Name: "name", Type: String, Positional: true, Description: "Plugin name (default: every plugin with an update)"},
				{Name: "check", Type: Bool, Description: "List the updates and install none"},
				refreshArg,
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				ups, err := b.Update(ctx, a.String("name"), a.Bool("check"), a.Bool("refresh"))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: formatUpdates(ups, waitingForUpdate(ctx, r, a.String("name"), ups), a.Bool("check")), JSON: PluginUpdateList{Items: pluginUpdates(ups)}}, nil
			},
		},
		Command{
			Name:      "plugin.uninstall",
			JSON:      reflect.TypeFor[PluginUninstalled](),
			NoPalette: true,
			Title:     "Uninstall Plugin",
			Description: "Disable a plugin, stop it, remove its threads (as thread remove does) and its package (for a dev " +
				"plugin only the link, never your folder). Its data, secrets and consent stay for a reinstall; --purge deletes " +
				"them too.",
			Category: "Plugin",
			Args: []ArgSpec{
				{Name: "name", Type: String, Required: true, Positional: true, Description: "Plugin name (code-foundry plugin list)"},
				{Name: "purge", Type: Bool, Description: "Also delete its data directory, its secrets in the Keychain, its logs and the consent given"},
			},
			Confirm:      "Uninstall plugin {name}?",
			ConfirmLabel: "Uninstall",
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) string {
				return uninstallConfirm(a.String("name"), a.Bool("purge"), pluginThreadCount(ctx, threads, a.String("name")))
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Uninstall(ctx, a.String("name"), a.Bool("purge"))
				if err != nil {
					return Result{}, err
				}
				msg := "uninstalled " + a.String("name")
				if res.Removed != "" {
					msg += " (removed " + res.Removed + ")"
				}
				if ids := res.RemovedThreadIDs; len(ids) > 0 {
					msg += "\nremoved " + ThreadsWords(len(ids)) + ": " + strings.Join(ids, ", ")
				}
				if p := res.Purged; len(p) > 0 {
					msg += "\ndeleted " + strings.Join(p, ", ")
				}
				return Result{Message: msg, JSON: PluginUninstalled{
					Name: a.String("name"), Removed: res.Removed,
					RemovedThreadIDs: res.RemovedThreadIDs, Purged: res.Purged,
				}}, nil
			},
		},
	)...)
}

// uninstallConfirm is plugin.uninstall's confirm text; n is how many threads the plugin
// has (they are removed), 0 when it has none or that is unknown.
func uninstallConfirm(name string, purge bool, n int) string {
	switch {
	case purge && n > 0:
		return "Uninstall plugin " + name + "? It removes " + ThreadsWords(n) + " and deletes its data, its secrets in the Keychain, its logs and the consent given."
	case purge:
		return "Uninstall plugin " + name + " and delete its data, its secrets in the Keychain, its logs and the consent given?"
	case n > 0:
		return "Uninstall plugin " + name + "? It removes " + ThreadsWords(n) + "; its data, secrets and consent stay (--purge deletes them)."
	}
	return "Uninstall plugin " + name + "? Its data, secrets and consent stay (--purge deletes them)."
}

// pluginThreadCount counts plugin name's threads, archived ones too; 0 when that cannot
// be asked.
func pluginThreadCount(ctx context.Context, threads PluginThreadLister, name string) int {
	if threads == nil {
		return 0
	}
	res, err := threads.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{Owner: PluginOwner(name), IncludeArchived: true}}))
	if err != nil {
		return 0
	}
	return len(res.Msg.GetThreads())
}

// ThreadsWords is "its N thread(s)", for messages about a plugin's threads.
func ThreadsWords(n int) string {
	if n == 1 {
		return "its 1 thread"
	}
	return fmt.Sprintf("its %d threads", n)
}

// installConsent is the confirm text of plugin.install --enable: what is added, where it
// comes from, and that it may read files and run programs. force says what taking the name deletes.
func installConsent(ctx context.Context, b PluginRegistryBackend, ref string, force bool) string {
	what, runs := ref, "It can read your files and run programs as you."
	if strings.HasPrefix(ref, "/") || strings.HasPrefix(ref, "~") {
		what = "the plugin in " + ref
	} else if strings.Contains(ref, "/") {
		what += " from its GitHub releases"
	} else if res, err := b.Browse(ctx, connect.NewRequest(&v1.BrowsePluginsRequest{})); err == nil {
		name, version, _ := strings.Cut(ref, "@")
		for _, e := range res.Msg.GetEntries() {
			if e.GetName() != name {
				continue
			}
			if version == "" {
				version = e.GetVersion()
			}
			what = fmt.Sprintf("%s %s from %s", e.GetDisplayName(), strings.TrimPrefix(version, "v"), e.GetRegistry())
			if e.GetBundled() {
				runs = "It adds pages that can read your files and use Code Foundry for you."
			}
			break
		}
	}
	text := "Install and enable " + what + "? " + runs
	if force {
		text += " If it takes the name of a plugin from another source, that plugin's secrets, data and threads are deleted."
	}
	return text
}

func installedMessage(r *InstallPluginResult, enable bool) string {
	p := r.Plugin
	var lines []string
	switch {
	case !r.Changed:
		lines = append(lines, fmt.Sprintf("%s %s is installed already (--force reinstalls it)", p.GetName(), r.Version))
	case r.Kind == "path":
		lines = append(lines, fmt.Sprintf("linked %s as dev plugin %s %s", r.Source, p.GetName(), r.Version))
	case r.PreviousVersion != "":
		lines = append(lines, fmt.Sprintf("updated %s %s → %s from %s", p.GetName(), r.PreviousVersion, r.Version, r.Source))
	default:
		lines = append(lines, fmt.Sprintf("installed %s %s from %s", p.GetName(), r.Version, r.Source))
	}
	for _, w := range r.Warnings {
		lines = append(lines, "warning: "+w)
	}
	switch {
	case enable && r.NeedsConsent:
		lines = append(lines, "not enabled: it needs your consent\n"+r.ConsentText)
	case enable || p.GetEnabled():
		lines = append(lines, enabledMessage(p))
	default:
		lines = append(lines, "disabled until you enable it: code-foundry plugin enable "+p.GetName())
	}
	return strings.Join(lines, "\n")
}

// relationNote is what plugin.browse's INSTALLED column adds to the installed version:
// the daemon's relation (PluginIndexEntry.relation), as Browse in the GUI shows it.
func relationNote(e *v1.PluginIndexEntry) string {
	switch e.GetRelation() {
	case v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_DEV:
		return " (dev)"
	case v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_UPDATE:
		return " (update)"
	case v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_OTHER_SOURCE:
		return " (installed from " + e.GetInstalledFrom() + ")"
	}
	return ""
}

// needsHostWords is why a plugin version is not offered: "linear 1.4.0 needs Code
// Foundry 0.31.0 or newer; this is 0.29.2".
func needsHostWords(name, version, minHost, host string) string {
	return fmt.Sprintf("%s %s needs %s; this is %s", name, version, hostWords(minHost), host)
}

// hostWords is the Code Foundry that a version needs, where minHost may not be known.
func hostWords(minHost string) string {
	if minHost == "" {
		return "a newer Code Foundry"
	}
	return "Code Foundry " + minHost + " or newer"
}

// heldOffer is the line for an update that needs a newer Code Foundry
// (PluginUpdate.HostVersion): no offer, and how to get it.
func heldOffer(u PluginUpdate) string {
	return "not offered: " + needsHostWords(u.Name, u.Version, u.NeedsHost, u.HostVersion) +
		" (update Code Foundry first: code-foundry update)"
}

// notOffered is the line for an update a registry lists of a plugin installed from
// another source (PluginUpdate.InstalledFrom): no offer, and how to switch.
func notOffered(u PluginUpdate) string {
	return fmt.Sprintf("not offered: %s %s from %s (installed from %s; `code-foundry plugin install %s --force` switches to it, deleting its secrets, data and consent)",
		u.Name, u.Version, u.Registry, u.InstalledFrom, u.Name)
}

// waitingForUpdate is a line for each installed plugin (only name's, when given) that this Code
// Foundry cannot run and ups has nothing for. It adds to the update's own answer, so a list
// that cannot be read adds nothing. Dev plugins are never updated.
func waitingForUpdate(ctx context.Context, r *Registry, name string, ups []PluginUpdate) []string {
	list, err := readOperation[pageapi.Plugins](ctx, r, "plugin.list", nil)
	if err != nil {
		return nil
	}
	var lines []string
	for _, p := range list.Items {
		if p.State != "incompatible" || p.Dev || name != "" && p.Name != name ||
			slices.ContainsFunc(ups, func(u PluginUpdate) bool { return u.Name == p.Name }) {
			continue
		}
		line := p.Error
		if p.NeedsUpdate == "plugin" {
			line += "; no version for this one is available yet"
		}
		lines = append(lines, line)
	}
	return lines
}

// formatUpdates is plugin.update's text: waiting are the lines of waitingForUpdate.
func formatUpdates(ups []PluginUpdate, waiting []string, check bool) string {
	var offers, held, others []PluginUpdate
	for _, u := range ups {
		switch {
		case u.HostVersion != "":
			held = append(held, u)
		case u.InstalledFrom != "":
			others = append(others, u)
		default:
			offers = append(offers, u)
		}
	}
	var lines []string
	switch {
	case len(offers) == 0 && len(waiting) == 0:
		lines = append(lines, "every plugin is up to date")
	case len(offers) == 0:
	case check:
		var sb strings.Builder
		tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "NAME\tINSTALLED\tAVAILABLE\tREGISTRY")
		for _, u := range offers {
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", u.Name, u.CurrentVersion, u.Version, u.Registry)
		}
		_ = tw.Flush()
		sb.WriteString("install with: code-foundry plugin update [<name>]")
		lines = append(lines, sb.String())
	default:
		lines = append(lines, updatedLines(offers)...)
	}
	lines = append(lines, waiting...)
	for _, u := range held {
		lines = append(lines, heldOffer(u))
	}
	for _, u := range others {
		lines = append(lines, notOffered(u))
	}
	return strings.Join(lines, "\n")
}

func updatedLines(ups []PluginUpdate) []string {
	var lines []string
	for _, u := range ups {
		switch {
		case u.Error != "":
			lines = append(lines, fmt.Sprintf("%s: update to %s failed: %s", u.Name, u.Version, u.Error))
		case !u.Updated:
			lines = append(lines, fmt.Sprintf("%s %s is installed already", u.Name, u.Version))
		default:
			lines = append(lines, fmt.Sprintf("updated %s %s → %s", u.Name, u.CurrentVersion, u.Version))
		}
	}
	return lines
}

// noRegistryMessage is plugin.browse's answer when plugins.registries lists none (its
// default): nothing to browse, and how to add one.
const noRegistryMessage = "no plugin registry is configured; add one in Settings → Plugins → Registries"

func formatBrowse(r *v1.BrowsePluginsResponse) string {
	if len(r.GetRegistries()) == 0 && len(r.GetEntries()) == 0 {
		return noRegistryMessage
	}
	var sb strings.Builder
	if len(r.GetEntries()) == 0 {
		sb.WriteString("no plugins in the registries\n")
	} else {
		tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "NAME\tVERSION\tINSTALLED\tDESCRIPTION")
		for _, e := range r.GetEntries() {
			inst := "-"
			if p := e.GetInstalled(); p != nil {
				inst = p.GetVersion() + relationNote(e)
			}
			version := e.GetVersion()
			if !e.GetAvailable() {
				version += " (no " + r.GetPlatform() + " build)"
			}
			switch {
			case e.GetNeedsHost() != nil:
				version += " (needs " + hostWords(e.GetNeedsHost().GetMinHostVersion()) + ")"
			case e.GetNeedsUpdate() != v1.PluginUpdateNeed_PLUGIN_UPDATE_NEED_UNSPECIFIED:
				version += " (for an older Code Foundry)"
			}
			desc := truncateRunes(e.GetDescription(), 60)
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", e.GetName(), version, inst, desc)
		}
		_ = tw.Flush()
		// An empty description leaves the row padded.
		lines := strings.Split(sb.String(), "\n")
		for i, l := range lines {
			lines[i] = strings.TrimRight(l, " ")
		}
		sb.Reset()
		sb.WriteString(strings.Join(lines, "\n"))
	}
	for _, reg := range r.GetRegistries() {
		line := fmt.Sprintf("registry %s: %d plugin(s)", reg.GetUrl(), reg.GetPlugins())
		if at := reg.GetFetchedAt(); at != nil {
			line += ", fetched " + at.AsTime().Local().Format("2006-01-02 15:04")
			if reg.GetCached() {
				line += " (cached)"
			}
		}
		if reg.GetError() != "" {
			line += "\n  error: " + reg.GetError()
		}
		for _, is := range reg.GetIssues() {
			line += "\n  issue: " + is
		}
		sb.WriteString(line + "\n")
	}
	return strings.TrimRight(sb.String(), "\n")
}
