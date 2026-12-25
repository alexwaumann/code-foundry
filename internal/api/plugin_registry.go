package api

import (
	"context"
	"errors"
	"slices"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
)

// PluginService's registry half: Browse, Install, Update, Uninstall. The store
// implements plugin.Installer; one that does not answers Unimplemented.

func (h *Plugin) installer() (plugin.Installer, error) {
	if inst, ok := h.store.(plugin.Installer); ok {
		return inst, nil
	}
	return nil, connect.NewError(connect.CodeUnimplemented, errors.New("this plugin store cannot install plugins"))
}

var _ command.PluginCopyBackend = (*Plugin)(nil)

// CopyBundled serves plugin.new --from through the daemon command registry: the copy's name.
func (h *Plugin) CopyBundled(ctx context.Context, name, as, parent string) (string, error) {
	copier, ok := h.store.(interface {
		CopyBundled(context.Context, string, string, string) (plugin.Plugin, error)
	})
	if !ok {
		return "", connect.NewError(connect.CodeUnimplemented, errors.New("this plugin store cannot copy bundled plugins"))
	}
	p, err := copier.CopyBundled(ctx, name, as, parent)
	if err != nil {
		return "", pluginError(err)
	}
	return p.Name, nil
}

// Browse lists the registries' plugins with what is installed of each.
func (h *Plugin) Browse(ctx context.Context, req *connect.Request[v1.BrowsePluginsRequest]) (*connect.Response[v1.BrowsePluginsResponse], error) {
	inst, err := h.installer()
	if err != nil {
		return nil, err
	}
	res, err := inst.Browse(ctx, req.Msg.GetRefresh())
	if err != nil {
		return nil, pluginError(err)
	}
	out := &v1.BrowsePluginsResponse{Platform: registry.Platform(), Registries: registriesToProto(res.Registries)}
	for _, e := range res.Entries {
		out.Entries = append(out.Entries, indexEntryToProto(e))
	}
	return connect.NewResponse(out), nil
}

// Install installs a plugin.
func (h *Plugin) Install(ctx context.Context, p command.InstallPluginParams) (*command.InstallPluginResult, error) {
	inst, err := h.installer()
	if err != nil {
		return nil, err
	}
	res, err := inst.Install(ctx, plugin.InstallRequest{
		Ref: p.Ref, Force: p.Force, Enable: p.Enable, Consent: p.Consent, Refresh: p.Refresh,
	})
	if err != nil {
		return nil, pluginError(err)
	}
	return &command.InstallPluginResult{
		Plugin: pluginToProto(res.Plugin), Kind: string(res.Kind), Source: res.Source, Version: res.Version,
		PreviousVersion: res.Previous, Changed: res.Changed, Warnings: res.Warnings,
		NeedsConsent: res.NeedsConsent, ConsentText: res.Consent, RemovedThreadIDs: res.RemovedThreads,
	}, nil
}

// Update installs (or with check lists) the registries' newer versions.
func (h *Plugin) Update(ctx context.Context, name string, check, refresh bool) ([]command.PluginUpdate, error) {
	inst, err := h.installer()
	if err != nil {
		return nil, err
	}
	ups, err := inst.Update(ctx, name, check, refresh)
	if err != nil {
		return nil, pluginError(err)
	}
	return pluginUpdates(ups), nil
}

// UpdateAsked installs the newer versions as the user was asked about them
// (plugin.Manager.UpdateAsked).
func (h *Plugin) UpdateAsked(ctx context.Context, name string, asked map[string]string) ([]command.PluginUpdate, error) {
	inst, err := h.installer()
	if err != nil {
		return nil, err
	}
	ups, err := inst.UpdateAsked(ctx, name, asked)
	if err != nil {
		return nil, pluginError(err)
	}
	return pluginUpdates(ups), nil
}

func pluginUpdates(ups []plugin.PluginUpdate) []command.PluginUpdate {
	var out []command.PluginUpdate
	for _, u := range ups {
		out = append(out, command.PluginUpdate{
			Name: u.Name, CurrentVersion: u.Current, Version: u.Version, Registry: u.Registry,
			Updated: u.Updated, Error: u.Error, InstalledFrom: u.InstalledFrom,
			NeedsHost: u.NeedsHost, HostVersion: u.Host,
		})
	}
	return out
}

// Uninstall removes a plugin.
func (h *Plugin) Uninstall(ctx context.Context, name string, purge bool) (*command.UninstallPluginResult, error) {
	inst, err := h.installer()
	if err != nil {
		return nil, err
	}
	res, err := inst.Uninstall(ctx, name, purge)
	if err != nil {
		return nil, pluginError(err)
	}
	return &command.UninstallPluginResult{Removed: res.Removed, Purged: res.Purged, RemovedThreadIDs: res.RemovedThreads}, nil
}

func registriesToProto(rs []registry.Status) []*v1.PluginRegistry {
	out := make([]*v1.PluginRegistry, len(rs))
	for i, r := range rs {
		out[i] = &v1.PluginRegistry{
			Url: r.URL, FetchedAt: timestamp(r.FetchedAt), Cached: r.Cached, Error: r.Error,
			Plugins: int32(r.Plugins), Issues: r.Issues,
		}
	}
	return out
}

func indexEntryToProto(e plugin.BrowseEntry) *v1.PluginIndexEntry {
	out := &v1.PluginIndexEntry{
		Name: e.Name, DisplayName: e.DisplayNameOr(), Description: e.Description, Repo: e.Repo, Version: e.Version,
		Protocol: int32(e.Protocol), MinHostVersion: e.MinHostVersion, Registry: e.Registry,
	}
	plats := make([]string, 0, len(e.Artifacts))
	for p := range e.Artifacts {
		plats = append(plats, p)
	}
	slices.Sort(plats)
	for _, p := range plats {
		a := e.Artifacts[p]
		out.Artifacts = append(out.Artifacts, &v1.PluginIndexArtifact{Platform: p, Url: a.URL, Sha256: a.SHA256})
	}
	_, out.Available = e.Artifact(registry.Platform())
	out.Bundled = e.Bundled
	out.Available = out.Available || e.Bundled
	if e.Installed != nil {
		out.Installed = pluginToProto(*e.Installed)
	}
	// The store's decision (plugin.Relation), not a version comparison here: an entry of
	// another source is no update even when it is newer.
	out.Relation = indexRelations[e.Relation]
	out.UpdateAvailable = e.Relation == plugin.RelationUpdate && e.NeedsUpdate == ""
	out.InstalledFrom = e.InstalledFrom
	out.NeedsUpdate = updateNeeds[e.NeedsUpdate]
	if e.NeedsUpdate == plugin.NeedsAppUpdate {
		out.NeedsHost = &v1.PluginHostNeed{Version: e.Version, MinHostVersion: e.NeedsHost, HostVersion: e.Host}
	}
	return out
}

var indexRelations = map[plugin.Relation]v1.PluginIndexRelation{
	plugin.RelationNotInstalled: v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_NOT_INSTALLED,
	plugin.RelationInstalled:    v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_INSTALLED,
	plugin.RelationUpdate:       v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_UPDATE,
	plugin.RelationDev:          v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_DEV,
	plugin.RelationOtherSource:  v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_OTHER_SOURCE,
}

// fillInstall sets a plugin's install record and update offer (pluginToProto).
func fillInstall(out *v1.Plugin, p plugin.Plugin) {
	if r := p.Installed; r != nil {
		out.Install = &v1.PluginInstall{
			Kind: string(r.Kind), Source: r.Source, Version: r.Version, Sha256: r.SHA256, InstalledAt: timestamp(r.InstalledAt),
		}
	}
	if u := p.Update; u != nil {
		out.UpdateAvailable, out.UpdateVersion, out.UpdateRegistry = true, u.Version, u.Registry
	}
	if h := p.HeldUpdate; h != nil {
		out.HeldUpdate = &v1.PluginHostNeed{Version: h.Version, MinHostVersion: h.NeedsHost, HostVersion: h.Host}
	}
}

var installPhases = map[plugin.InstallPhase]v1.PluginInstallPhase{
	plugin.InstallResolving:   v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_RESOLVING,
	plugin.InstallDownloading: v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_DOWNLOADING,
	plugin.InstallVerifying:   v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_VERIFYING,
	plugin.InstallExtracting:  v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_EXTRACTING,
	plugin.InstallSwapping:    v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_INSTALLING,
	plugin.InstallDone:        v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_DONE,
	plugin.InstallFailed:      v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_FAILED,
}

// registryEventToProto converts the registry half's bus events (pluginEventToProto).
func registryEventToProto(ev plugin.Event) *v1.PluginEvent {
	switch e := ev.(type) {
	case plugin.InstallProgress:
		return &v1.PluginEvent{Event: &v1.PluginEvent_InstallProgress{InstallProgress: &v1.PluginInstallProgress{
			Ref: e.Ref, Name: e.Name, Version: e.Version, Phase: installPhases[e.Phase], Message: e.Message, Bytes: e.Bytes,
		}}}
	case plugin.RegistryChanged:
		return &v1.PluginEvent{Event: &v1.PluginEvent_RegistryEpoch{RegistryEpoch: e.Epoch}}
	}
	return nil
}
