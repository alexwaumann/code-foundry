package plugin

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// Browse, update checks and updates. The registries' last index is kept in
// installState.merged; every plugin's Plugin.Update is computed from it when the snapshot
// is built, so it is never stale against the installed version. Nothing here installs
// anything on its own: CheckUpdates only records offers, and Update runs only when asked.

// UpdateOffer is a newer version of an installed plugin that a registry lists, or, for a
// plugin installed straight from a GitHub repository that no registry lists, that the
// repository's latest release is.
type UpdateOffer struct {
	Version string
	// Registry is the URL of the registry listing it (https://github.com/<owner>/<repo>
	// for a release).
	Registry string
	// Ref installs it: "<owner>/<repo>@<tag>" for a plugin installed from a release (its
	// repository's latest, or the version a registry entry of that repository lists);
	// "" installs the name from the registries.
	Ref string
	// MinHost is the version's minHostVersion: the oldest Code Foundry it runs on ("" for
	// any). An offer this Code Foundry is too old for is held (Plugin.HeldUpdate), not an
	// update (minhost.go).
	MinHost string
	// Protocol is the one that the version was made for, as far as it is known (0: not).
	Protocol int
}

// RegistryChanged is published when the merged index changes (an entry added, removed,
// bumped, moved to another registry, or corrected in place) or the configured registries do: clients
// showing Browse read it again. Epoch grows by one per change in this daemon's lifetime.
type RegistryChanged struct{ Epoch uint64 }

func (RegistryChanged) isPluginEvent() {}

// Relation is how a registry entry stands to the installed plugin of its name: the one
// decision behind Browse's rows, Plugin.Update and `plugin update --check`. Clients
// read it; they do not derive it.
type Relation string

const (
	// RelationNotInstalled: no plugin of the name is installed. Install.
	RelationNotInstalled Relation = "not_installed"
	// RelationInstalled: installed from the entry's source, at its version or newer.
	RelationInstalled Relation = "installed"
	// RelationUpdate: installed from the entry's source, older. Update.
	RelationUpdate Relation = "update"
	// RelationDev: a dev link of the name. Neither installed over nor updated from here.
	RelationDev Relation = "dev"
	// RelationOtherSource: installed from another source (another registry, another
	// repository's releases, or put in plugins/ by hand). Neither Install nor Update: the
	// entry's package would take the name over (origin.go), which only
	// `plugin install --force` does.
	RelationOtherSource Relation = "other_source"
)

// sameSource reports whether entry e comes from the source p was installed from: the
// registry it was installed from, or, for a plugin installed from a GitHub release, an
// entry of that repository (whichever registry lists it: the registry only points at
// the releases it came from). A package put in plugins/ by hand, or linked, has no
// source a registry entry can match.
func sameSource(p Plugin, e registry.Entry) bool {
	if p.Installed == nil {
		return false
	}
	switch p.Installed.Kind {
	case KindRegistry:
		return p.Installed.Source == e.Registry
	case KindGitHub:
		return e.Repo != "" && strings.EqualFold(p.Installed.Source, e.Repo)
	}
	return false
}

// relate is entry e's relation to p, the installed plugin of its name (nil when none).
func relate(p *Plugin, e registry.Entry) Relation {
	switch {
	case p == nil:
		return RelationNotInstalled
	case p.Dev:
		return RelationDev
	case !sameSource(*p, e):
		return RelationOtherSource
	case p.Manifest.Version != "" && registry.Newer(e.Version, p.Manifest.Version) && !madeForOlder(e):
		return RelationUpdate
	}
	return RelationInstalled
}

// madeForOlder reports an entry that only older versions of Code Foundry run: newer than the
// installed version or not, it is no update.
func madeForOlder(e registry.Entry) bool {
	return e.Protocol != 0 && e.Protocol < pluginsdk.ProtocolVersion
}

// entryCompatible is compatible for a registry's entry. One that names no protocol may be
// installed: the package says what it was made for (checkPackage).
func (m *Manager) entryCompatible(e registry.Entry) error {
	return m.compatible(cmp.Or(e.DisplayName, e.Name), e.Version, cmp.Or(e.Protocol, pluginsdk.ProtocolVersion), e.MinHostVersion)
}

// SourceLabel is where p was installed from, short, for "installed from <label>": a
// registry's URL without its scheme (and github.com/), owner/repo for a release, the
// folder of a dev link, or "the plugins folder" for a package put there by hand.
func SourceLabel(p Plugin) string {
	switch {
	case p.Dev && p.DevPath != "":
		return p.DevPath
	case p.Installed == nil:
		return "the plugins folder"
	case p.Installed.Kind == KindRegistry:
		return ShortURL(p.Installed.Source)
	}
	return p.Installed.Source
}

// ShortURL is a registry or repository URL without its scheme and github.com host:
// "alexwaumann/code-foundry-plugins", "127.0.0.1:8765/index.json" (the GUI's
// shortSource).
func ShortURL(u string) string {
	u = strings.TrimPrefix(strings.TrimPrefix(u, "https://"), "http://")
	return strings.TrimPrefix(u, "github.com/")
}

// offerFor is the update offered for p, a non-dev plugin, and only ever from the source
// it was installed from (relate): its registry's entry; for a GitHub release install, a
// registry entry of the same repository (installed as that repository's release, so it
// stays a release install of the same origin), else the repository's latest release
// (releases, from the last CheckUpdates). Another source's entry of the name is never an
// offer: installing it would be a takeover (origin.go), which only
// `plugin install --force` does. Nor is anything an offer for a package put in plugins/
// by hand (no source to match).
func offerFor(p Plugin, merged registry.Merged, releases map[string]UpdateOffer) (UpdateOffer, bool) {
	if p.Dev || p.Manifest.Version == "" {
		return UpdateOffer{}, false
	}
	e, listed := merged.Entry(p.Name)
	if listed && sameSource(p, e) {
		if relate(&p, e) != RelationUpdate {
			return UpdateOffer{}, false
		}
		o := UpdateOffer{Version: e.Version, Registry: e.Registry, MinHost: e.MinHostVersion, Protocol: cmp.Or(e.Protocol, pluginsdk.ProtocolVersion)}
		if p.Installed.Kind == KindGitHub {
			o.Ref = p.Installed.Source + "@v" + e.Version
		}
		return o, true
	}
	if fromRepo(p, merged) {
		r, ok := releases[p.Name]
		if !ok || !strings.EqualFold(r.Registry, "https://github.com/"+p.Installed.Source) || !registry.Newer(r.Version, p.Manifest.Version) {
			return UpdateOffer{}, false
		}
		return r, true
	}
	return UpdateOffer{}, false
}

// fromRepo reports whether p was installed from a GitHub release that no registry entry
// of the same repository lists: its updates come from the repository's releases.
func fromRepo(p Plugin, merged registry.Merged) bool {
	if p.Installed == nil || p.Installed.Kind != KindGitHub {
		return false
	}
	e, ok := merged.Entry(p.Name)
	return !ok || !sameSource(p, e)
}

// checkReleases asks, once per update check, each plugin installed from a GitHub
// repository that no registry lists for its latest release, and records the offers.
// What a newer release needs is read from its tarball (releaseNeeds) the first
// time that version is seen. A failure keeps the last answer (logged at debug: gh may be
// offline).
func (m *Manager) checkReleases(ctx context.Context) {
	m.inst.mu.Lock()
	merged := m.inst.merged
	m.inst.mu.Unlock()
	for _, p := range m.Snapshot().Plugins {
		if p.Dev || !fromRepo(p, merged) {
			continue
		}
		repo := p.Installed.Source
		version, tag, err := m.opts.Registry.Fetcher().LatestVersion(ctx, repo)
		if err != nil {
			m.log.Debug("plugin update check: release", "plugin", p.Name, "repo", repo, "err", err)
			continue
		}
		o := UpdateOffer{Version: version, Registry: "https://github.com/" + repo, Ref: repo + "@" + tag}
		m.inst.mu.Lock()
		old, had := m.inst.releases[p.Name]
		m.inst.mu.Unlock()
		if had && old.Version == o.Version && old.Ref == o.Ref {
			o.MinHost, o.Protocol = old.MinHost, old.Protocol
		} else if registry.Newer(version, p.Manifest.Version) {
			protocol, minHost, err := m.releaseNeeds(ctx, repo, tag)
			if err != nil {
				m.log.Debug("plugin update check: release manifest", "plugin", p.Name, "repo", repo, "tag", tag, "err", err)
				continue
			}
			o.MinHost, o.Protocol = minHost, protocol
		}
		m.inst.mu.Lock()
		old, had = m.inst.releases[p.Name]
		next := maps.Clone(m.inst.releases)
		if next == nil {
			next = map[string]UpdateOffer{}
		}
		next[p.Name] = o
		m.inst.releases = next
		m.inst.mu.Unlock()
		if !had || old != o {
			m.update(p.Name, nil, func(*entry) {})
		}
	}
}

// setMerged records the registries' latest index and publishes what changed: each
// plugin whose update offer changed, and RegistryChanged when the index did.
func (m *Manager) setMerged(merged registry.Merged) {
	m.inst.mu.Lock()
	m.inst.merged = merged
	releases := m.inst.releases
	fp := merged.Fingerprint()
	changed := fp != m.inst.fp
	if changed {
		m.inst.fp = fp
		m.inst.epoch++
	}
	epoch := m.inst.epoch
	m.inst.mu.Unlock()
	for _, p := range m.Snapshot().Plugins {
		// The record matters for offerFor; the snapshot's is current.
		o, ok := offerFor(p, merged, releases)
		cur := p.Update
		if p.HeldUpdate != nil {
			cur = &p.HeldUpdate.UpdateOffer
		}
		if (cur == nil) == !ok && (cur == nil || *cur == o) {
			continue
		}
		m.update(p.Name, nil, func(*entry) {})
	}
	if changed {
		bus.Publish[Event](m.opts.Bus, RegistryChanged{Epoch: epoch})
	}
}

// SetRegistries points the registry client at the plugins.registries setting's
// registries and re-reads their cached indexes (no network).
func (m *Manager) SetRegistries(locs []registry.Location) {
	if m.opts.Registry == nil {
		return
	}
	if m.opts.Registry.SetLocations(locs) {
		m.setMerged(m.opts.Registry.Cached())
	}
}

// PluginUpdate is one plugin's update: offered (CheckUpdates) or done (Update).
type PluginUpdate struct {
	Name     string
	Current  string
	Version  string
	Registry string
	// Ref installs it (UpdateOffer.Ref): "" installs Name from the registries.
	Ref string
	// Updated: Update installed it. Error: it failed (the others still ran).
	Updated bool
	Error   string
	// InstalledFrom, when set, makes this no offer: Registry lists Version, newer, but the
	// plugin was installed from another source (SourceLabel), so it is not offered and
	// Update skips it (RelationOtherSource; `plugin install --force` switches).
	InstalledFrom string
	// Host, when set, makes this no offer either: Version needs a newer Code Foundry than
	// this one, which is Host (Plugin.HeldUpdate); NeedsHost or newer, when its author said
	// which. Update skips it.
	NeedsHost, Host string
}

// CheckUpdates reads the registries (the cached indexes within their TTL unless
// refresh) and returns the installed plugins their own source lists a newer version of
// (offerFor), and those installed from a GitHub repository no registry lists whose
// latest release is newer (one `gh release view` per such plugin per call). After the
// offers come the versions that need a newer Code Foundry (Host set), then the
// entries that are no offer because the plugin came from elsewhere (InstalledFrom set)
// but list a newer version. It installs nothing; the snapshot's
// Plugin.Update carries the same offers.
func (m *Manager) CheckUpdates(ctx context.Context, refresh bool) ([]PluginUpdate, error) {
	if m.opts.Registry == nil {
		return nil, fmt.Errorf("%w: this daemon has no plugin registry client", ErrFailedPrecondition)
	}
	m.setMerged(m.opts.Registry.Read(ctx, refresh))
	m.checkReleases(ctx)
	snap := m.Snapshot()
	var out []PluginUpdate
	for _, p := range snap.Plugins {
		if p.Update != nil {
			out = append(out, PluginUpdate{Name: p.Name, Current: p.Manifest.Version, Version: p.Update.Version,
				Registry: p.Update.Registry, Ref: p.Update.Ref})
		}
	}
	for _, p := range snap.Plugins {
		if h := p.HeldUpdate; h != nil {
			out = append(out, PluginUpdate{Name: p.Name, Current: p.Manifest.Version, Version: h.Version,
				Registry: h.Registry, Ref: h.Ref, NeedsHost: h.NeedsHost, Host: h.Host})
		}
	}
	m.inst.mu.Lock()
	merged := m.inst.merged
	m.inst.mu.Unlock()
	for _, e := range merged.Entries {
		if m.bundledSource(snap, e.Name) != nil {
			continue
		}
		p, ok := snap.Plugin(e.Name)
		if !ok || relate(&p, e) != RelationOtherSource || madeForOlder(e) || p.Manifest.Version == "" || !registry.Newer(e.Version, p.Manifest.Version) {
			continue
		}
		if p.Update != nil && !registry.Newer(e.Version, p.Update.Version) {
			continue // its own source offers as much
		}
		if p.HeldUpdate != nil && !registry.Newer(e.Version, p.HeldUpdate.Version) {
			continue // its own source lists as much (needing a newer Code Foundry)
		}
		out = append(out, PluginUpdate{Name: p.Name, Current: p.Manifest.Version, Version: e.Version, Registry: e.Registry,
			InstalledFrom: SourceLabel(p)})
	}
	return out, nil
}

// Update installs the offered update of one plugin (name) or of every plugin with one.
// An enabled plugin stays enabled, whatever its new version asks for. check only reports the offers. A dev plugin is never updated.
func (m *Manager) Update(ctx context.Context, name string, check, refresh bool) ([]PluginUpdate, error) {
	return m.updateHeld(ctx, name, check, refresh, nil)
}

// UpdateAsked is Update held to what the user was asked about: asked is the version of each
// enabled plugin's update that they allowed, by name. An enabled plugin with an offer that asked
// does not name at that version refuses the whole call before anything is installed, and each
// offer installs the version that was checked, not one listed after it. A disabled plugin's
// update runs nothing until it is enabled, which asks. It reads the cached indexes.
func (m *Manager) UpdateAsked(ctx context.Context, name string, asked map[string]string) ([]PluginUpdate, error) {
	if asked == nil {
		asked = map[string]string{}
	}
	return m.updateHeld(ctx, name, false, false, asked)
}

func (m *Manager) updateHeld(ctx context.Context, name string, check, refresh bool, asked map[string]string) ([]PluginUpdate, error) {
	if name != "" {
		p, ok := m.Snapshot().Plugin(name)
		if !ok {
			return nil, fmt.Errorf("%w: no plugin %q", ErrNotFound, name)
		}
		if p.Dev {
			return nil, fmt.Errorf("%w: %s is a dev plugin (linked from %s): rebuild it there, or `plugin install %s --force` to replace the link", ErrFailedPrecondition, name, p.DevPath, name)
		}
	}
	offers, err := m.CheckUpdates(ctx, refresh)
	if err != nil {
		return nil, err
	}
	if name != "" {
		offers = slices.DeleteFunc(offers, func(u PluginUpdate) bool { return u.Name != name })
	}
	if check {
		return offers, nil
	}
	if asked != nil {
		snap := m.Snapshot()
		for _, u := range offers {
			if p, ok := snap.Plugin(u.Name); ok && p.Enabled && u.InstalledFrom == "" && u.Host == "" && asked[u.Name] != u.Version {
				return nil, fmt.Errorf("%w: plugin %s has %s on offer now, which the user was not asked about; nothing was updated", ErrFailedPrecondition, u.Name, u.Version)
			}
		}
	}
	for i := range offers {
		u := &offers[i]
		if u.InstalledFrom != "" || u.Host != "" {
			continue // not an offer (another source lists it, or it needs a newer Code Foundry)
		}
		ref := u.Name
		switch {
		case u.Ref != "":
			ref = u.Ref // a release's tag
		case asked != nil:
			ref += "@" + u.Version // the version checked, not the latest by then
		}
		res, err := m.Install(ctx, InstallRequest{Ref: ref})
		if err != nil {
			u.Error = plainWords(err)
			continue
		}
		u.Updated, u.Version = res.Changed, res.Version
	}
	return offers, nil
}

// BrowseEntry is a registry entry with what is installed of it.
type BrowseEntry struct {
	registry.Entry
	Bundled bool // available offline without a platform download
	// Installed is the plugin as installed, when it is.
	Installed *Plugin
	// Relation is the entry's relation to Installed: what Browse offers (Install, Update,
	// or nothing).
	Relation Relation
	// InstalledFrom is where Installed came from (SourceLabel) when Relation is
	// RelationOtherSource; else empty.
	InstalledFrom string
	// NeedsUpdate is what has to be updated before this Code Foundry (its version is Host)
	// runs the entry's version. Unless it is empty neither Install nor Update is offered,
	// whatever Relation says.
	NeedsUpdate UpdateNeed
	Host        string
	// NeedsHost is HeldUpdate.NeedsHost, for an entry that needs a newer Code Foundry.
	NeedsHost string
}

// BrowseResult is Browse's answer.
type BrowseResult struct {
	Entries    []BrowseEntry
	Registries []registry.Status
}

// Browse returns every registry's plugins merged by name (the first registry listing a
// name wins), each with the installed plugin of that name and its relation to it (the
// decision offerFor makes), and each registry's state.
// refresh reads every registry again instead of its cached index.
func (m *Manager) Browse(ctx context.Context, refresh bool) (BrowseResult, error) {
	var merged registry.Merged
	if m.opts.Registry != nil {
		merged = m.opts.Registry.Read(ctx, refresh)
		m.setMerged(merged)
	} else if len(m.bundles) == 0 {
		return BrowseResult{}, fmt.Errorf("%w: this daemon has no plugin registry client", ErrFailedPrecondition)
	}
	snap := m.Snapshot()
	out := BrowseResult{Entries: make([]BrowseEntry, 0, len(merged.Entries)), Registries: merged.Registries}
	m.browseBundles(snap, &out)
	for _, e := range merged.Entries {
		if m.bundledSource(snap, e.Name) != nil {
			continue
		}
		be := BrowseEntry{Entry: e}
		if p, ok := snap.Plugin(e.Name); ok {
			be.Installed = &p
		}
		be.Relation = relate(be.Installed, e)
		if be.Relation == RelationOtherSource {
			be.InstalledFrom = SourceLabel(*be.Installed)
		}
		be.NeedsUpdate, be.Host = updateNeed(m.entryCompatible(e)), m.HostVersion()
		if be.NeedsUpdate == NeedsAppUpdate {
			be.NeedsHost = m.needsHostVersion(e.MinHostVersion)
		}
		out.Entries = append(out.Entries, be)
	}
	return out, nil
}

// Installer is the plugin store's registry half: browse, install, update, uninstall.
// *Manager implements it.
type Installer interface {
	Browse(ctx context.Context, refresh bool) (BrowseResult, error)
	Install(ctx context.Context, req InstallRequest) (InstallResult, error)
	Update(ctx context.Context, name string, check, refresh bool) ([]PluginUpdate, error)
	UpdateAsked(ctx context.Context, name string, asked map[string]string) ([]PluginUpdate, error)
	Uninstall(ctx context.Context, name string, purge bool) (UninstallResult, error)
}

var _ Installer = (*Manager)(nil)
