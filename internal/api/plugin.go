package api

import (
	"context"
	"errors"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
	"github.com/alexwaumann/code-foundry/internal/shot"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Plugin implements codefoundryv1connect.PluginServiceHandler over a plugin.Store.
type Plugin struct {
	store    plugin.Store
	surfaces plugin.Surfaces    // nil: WatchSurface, GetSurface and Act are unimplemented
	shots    *shot.Broker       // nil: ShotSurface is unimplemented (WithShots)
	fetch    *proxyfetch.Client // ProxyFetch's client (WithFetch)
	beat     time.Duration      // WatchSurface's heartbeat interval; zero is HeartbeatInterval
	// The plugins dir and the parent of the data dirs, as List reports them (WithDirs).
	pluginsDir, dataDir string
}

var _ codefoundryv1connect.PluginServiceHandler = (*Plugin)(nil)

// NewPlugin returns a PluginService handler. b must be the bus the store publishes
// plugin.Event on.
func NewPlugin(store plugin.Store) *Plugin { return &Plugin{store: store} }

// WithDirs sets the directories List reports: the packages' (paths.Plugins) and the parent
// of each plugin's data dir (paths.PluginData), so the GUI names the real ones.
func (h *Plugin) WithDirs(plugins, data string) *Plugin {
	h.pluginsDir, h.dataDir = plugins, data
	return h
}

// Route mounts the service.
func (h *Plugin) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewPluginServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// List returns every plugin, with each surface's availability in the request's context.
func (h *Plugin) List(_ context.Context, req *connect.Request[v1.ListPluginsRequest]) (*connect.Response[v1.ListPluginsResponse], error) {
	out := pluginsToProto(h.store.Snapshot().Plugins)
	h.fillAvailability(out, contextFromProto(req.Msg.GetContext()))
	return connect.NewResponse(&v1.ListPluginsResponse{Plugins: out, PluginsDir: h.pluginsDir, DataDir: h.dataDir}), nil
}

// Enable turns a plugin on, or reports the consent it needs.
func (h *Plugin) Enable(ctx context.Context, req *connect.Request[v1.EnablePluginRequest]) (*connect.Response[v1.EnablePluginResponse], error) {
	var res plugin.EnableResult
	var err error
	if d := req.Msg.GetConsentDigest(); d != "" && req.Msg.GetConsent() {
		res, err = h.store.EnableShown(ctx, req.Msg.GetName(), d)
	} else {
		res, err = h.store.Enable(ctx, req.Msg.GetName(), req.Msg.GetConsent())
	}
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.EnablePluginResponse{
		Plugin: pluginToProto(res.Plugin), NeedsConsent: res.NeedsConsent, ConsentText: res.Consent,
	}), nil
}

// Disable stops a plugin.
func (h *Plugin) Disable(ctx context.Context, req *connect.Request[v1.DisablePluginRequest]) (*connect.Response[v1.DisablePluginResponse], error) {
	p, err := h.store.Disable(ctx, req.Msg.GetName())
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.DisablePluginResponse{Plugin: pluginToProto(p)}), nil
}

// SetSkill turns one of a plugin's skills on or off.
func (h *Plugin) SetSkill(ctx context.Context, req *connect.Request[v1.SetPluginSkillRequest]) (*connect.Response[v1.SetPluginSkillResponse], error) {
	p, err := h.store.SetSkill(ctx, req.Msg.GetName(), req.Msg.GetSkill(), req.Msg.GetEnabled())
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.SetPluginSkillResponse{Plugin: pluginToProto(p)}), nil
}

// Restart starts a plugin afresh.
func (h *Plugin) Restart(ctx context.Context, req *connect.Request[v1.RestartPluginRequest]) (*connect.Response[v1.RestartPluginResponse], error) {
	p, err := h.store.Restart(ctx, req.Msg.GetName())
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.RestartPluginResponse{Plugin: pluginToProto(p)}), nil
}

// Dev links a plugin folder and enables it.
func (h *Plugin) Dev(ctx context.Context, req *connect.Request[v1.DevPluginRequest]) (*connect.Response[v1.DevPluginResponse], error) {
	m := req.Msg
	var res plugin.EnableResult
	var err error
	if d := m.GetConsentDigest(); d != "" && m.GetConsent() && !m.GetDryRun() {
		res, err = h.store.DevShown(ctx, m.GetPath(), d, m.GetForce())
	} else {
		res, err = h.store.Dev(ctx, m.GetPath(), m.GetConsent(), m.GetDryRun(), m.GetForce())
	}
	if err != nil {
		return nil, pluginError(err)
	}
	if !m.GetDryRun() && !res.NeedsConsent && (m.Watch != nil || m.GetBuild() != "") {
		on := res.Plugin.DevWatch
		if m.Watch != nil {
			on = m.GetWatch()
		}
		p, err := h.store.SetDevWatch(ctx, res.Plugin.Name, on, m.GetBuild())
		if err != nil {
			return nil, pluginError(err)
		}
		res.Plugin = p
	}
	return connect.NewResponse(&v1.DevPluginResponse{
		Plugin: pluginToProto(res.Plugin), NeedsConsent: res.NeedsConsent, ConsentText: res.Consent,
		RemovedThreadIds: res.RemovedThreads,
	}), nil
}

// Reload rescans the plugins directory.
func (h *Plugin) Reload(ctx context.Context, _ *connect.Request[v1.ReloadPluginsRequest]) (*connect.Response[v1.ReloadPluginsResponse], error) {
	if err := h.store.Reload(ctx); err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.ReloadPluginsResponse{}), nil
}

// Logs returns a plugin's log tail.
func (h *Plugin) Logs(_ context.Context, req *connect.Request[v1.PluginLogsRequest]) (*connect.Response[v1.PluginLogsResponse], error) {
	name := req.Msg.GetName()
	lines, err := h.store.Logs(name, int(req.Msg.GetLines()))
	if err != nil {
		return nil, pluginError(err)
	}
	out := &v1.PluginLogsResponse{}
	if p, ok := h.store.Snapshot().Plugin(name); ok {
		out.Path = p.LogPath
	}
	for _, l := range lines {
		out.Lines = append(out.Lines, pluginLogLineToProto(l))
	}
	return connect.NewResponse(out), nil
}

// FollowLogs streams a plugin's log.
func (h *Plugin) FollowLogs(ctx context.Context, req *connect.Request[v1.FollowPluginLogsRequest], stream *connect.ServerStream[v1.PluginLogLine]) error {
	ch, err := h.store.FollowLogs(ctx, req.Msg.GetName(), int(req.Msg.GetLines()))
	if err != nil {
		return pluginError(err)
	}
	// Flush the headers now: the first line may be a long way off.
	if err := stream.Send(nil); err != nil {
		return err
	}
	for l := range ch {
		if err := stream.Send(pluginLogLineToProto(l)); err != nil {
			return err
		}
	}
	return nil
}

// ListSecretShares serves the host's review panel. It never sees values.
func (h *Plugin) ListSecretShares(ctx context.Context, _ *connect.Request[v1.ListSecretSharesRequest]) (*connect.Response[v1.ListSecretSharesResponse], error) {
	shares, err := h.store.SecretShares(ctx)
	if err != nil {
		return nil, pluginError(err)
	}
	out := &v1.ListSecretSharesResponse{}
	for _, s := range shares {
		out.Shares = append(out.Shares, &v1.PluginSecretShare{Id: s.ID, Owner: s.Owner, Recipient: s.Recipient, Key: s.Key, Access: string(s.Access), Decision: string(s.Decision)})
	}
	return connect.NewResponse(out), nil
}

func (h *Plugin) DecideSecretShare(ctx context.Context, req *connect.Request[v1.DecideSecretShareRequest]) (*connect.Response[v1.DecideSecretShareResponse], error) {
	if err := h.store.DecideSecretShare(ctx, req.Msg.Id, req.Msg.Allow); err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.DecideSecretShareResponse{}), nil
}

// ListSecrets returns a plugin's secret names.
func (h *Plugin) ListSecrets(ctx context.Context, req *connect.Request[v1.ListPluginSecretsRequest]) (*connect.Response[v1.ListPluginSecretsResponse], error) {
	list, err := h.store.Secrets(ctx, req.Msg.GetName())
	if err != nil {
		return nil, pluginError(err)
	}
	out := &v1.ListPluginSecretsResponse{}
	for _, s := range list {
		out.Secrets = append(out.Secrets, &v1.PluginSecret{Key: s.Key, ServiceOrigin: s.ServiceOrigin, UpdatedAt: timestamppb.New(s.UpdatedAt)})
	}
	return connect.NewResponse(out), nil
}

// DeleteSecret removes one secret.
func (h *Plugin) DeleteSecret(ctx context.Context, req *connect.Request[v1.DeletePluginSecretRequest]) (*connect.Response[v1.DeletePluginSecretResponse], error) {
	if err := h.store.DeleteSecret(ctx, req.Msg.GetName(), req.Msg.GetKey()); err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.DeletePluginSecretResponse{}), nil
}

// pluginEventToProto converts a bus event (or a *plugin.Snapshot) to the wire event.
func pluginEventToProto(ev plugin.Event) *v1.PluginEvent {
	switch e := ev.(type) {
	case *plugin.Snapshot:
		return &v1.PluginEvent{Event: &v1.PluginEvent_Snapshot{Snapshot: &v1.PluginSnapshot{Plugins: pluginsToProto(e.Plugins)}}}
	case plugin.Changed:
		return &v1.PluginEvent{Event: &v1.PluginEvent_Updated{Updated: pluginToProto(e.Plugin)}}
	case plugin.Removed:
		return &v1.PluginEvent{Event: &v1.PluginEvent_RemovedName{RemovedName: e.Name}}
	case plugin.AvailabilityChanged:
		return &v1.PluginEvent{Event: &v1.PluginEvent_AvailabilityEpoch{AvailabilityEpoch: e.Epoch}}
	}
	return registryEventToProto(ev)
}

var updateNeeds = map[plugin.UpdateNeed]v1.PluginUpdateNeed{
	plugin.NeedsPluginUpdate: v1.PluginUpdateNeed_PLUGIN_UPDATE_NEED_PLUGIN,
	plugin.NeedsAppUpdate:    v1.PluginUpdateNeed_PLUGIN_UPDATE_NEED_APP,
}

var pluginStates = map[plugin.State]v1.PluginState{
	plugin.StateDisabled:     v1.PluginState_PLUGIN_STATE_DISABLED,
	plugin.StateStarting:     v1.PluginState_PLUGIN_STATE_STARTING,
	plugin.StateRunning:      v1.PluginState_PLUGIN_STATE_RUNNING,
	plugin.StateCrashed:      v1.PluginState_PLUGIN_STATE_CRASHED,
	plugin.StateStopping:     v1.PluginState_PLUGIN_STATE_STOPPING,
	plugin.StateStopped:      v1.PluginState_PLUGIN_STATE_STOPPED,
	plugin.StateFailed:       v1.PluginState_PLUGIN_STATE_FAILED,
	plugin.StateIncompatible: v1.PluginState_PLUGIN_STATE_INCOMPATIBLE,
}

func pluginsToProto(ps []plugin.Plugin) []*v1.Plugin {
	out := make([]*v1.Plugin, len(ps))
	for i, p := range ps {
		out[i] = pluginToProto(p)
	}
	return out
}

func pluginToProto(p plugin.Plugin) *v1.Plugin {
	// A manifest that was made for another protocol, or refused for a typo, may have words this
	// one has none for: what uses them is left out, and the rest, with the plugin's name, version
	// and what is wrong, is shown. One that loaded has no such words.
	mf := p.Manifest.Supported()
	out := &v1.Plugin{
		Name: p.Name, DisplayName: p.DisplayName(), Version: mf.Version, Description: mf.Description,
		State: pluginStates[p.State], NeedsUpdate: updateNeeds[p.NeedsUpdate], Enabled: p.Enabled,
		Dev: p.Dev, DevPath: p.DevPath, Dir: p.Dir, LastError: p.LastError, Issues: p.Issues,
		ConsentedAt: timestamp(p.ConsentedAt), NeedsConsent: p.NeedsConsent, ConsentText: p.Consent,
		Pid: int32(p.PID), StartedAt: timestamp(p.StartedAt),
		NextRestartAt: timestamp(p.NextRestartAt), Restarts: int32(p.Restarts), Protocol: int32(p.Protocol),
		Capabilities: p.Capabilities, LogPath: p.LogPath, MinHostVersion: mf.MinHostVersion,
		BackgroundTabs: p.BackgroundTabs(),
	}
	fillInstall(out, p)
	for _, c := range mf.Commands {
		menus := make([]string, len(c.Menus))
		for i, m := range c.Menus {
			menus[i] = string(m)
		}
		out.Commands = append(out.Commands, &v1.PluginCommand{Name: plugin.Prefix(p.Name) + c.Name, Title: c.Title, Description: c.Description, Menus: menus})
	}
	for _, s := range mf.Surfaces {
		scope, placements := s.Scope, s.Placement
		if scope == "" {
			scope = pluginsdk.ScopeThread
		}
		if len(placements) == 0 {
			placements = []pageapi.PluginPlacement{pluginsdk.PlacementPanel}
		}
		words := make([]string, len(placements))
		for i, p := range placements {
			words[i] = string(p)
		}
		out.Surfaces = append(out.Surfaces, &v1.PluginSurface{Id: s.ID, Title: s.Title, Icon: s.Icon, Scope: string(scope), Placements: words,
			Provides: s.Provides, When: s.When, ShowCommand: plugin.ShowCommand(p.Name, s.ID), Kind: plugin.SurfaceKind(p.Name, s.ID)})
	}
	out.Wakes = pluginWakesToProto(p.Name, mf.Wakes)
	for _, s := range p.Skills {
		out.Skills = append(out.Skills, &v1.PluginSkill{Name: s.Name, Description: s.Description, Enabled: s.Enabled})
	}
	if p.Dev {
		out.DevWatch = p.DevWatch
		b := p.DevBuild
		out.DevBuild = &v1.PluginDevBuild{Command: b.Command, State: devBuildStates[b.State], ExitCode: int32(b.ExitCode), FinishedAt: timestamp(b.FinishedAt)}
	}
	return out
}

var devBuildStates = map[plugin.DevBuildState]v1.PluginDevBuildState{
	plugin.DevBuildNone:    v1.PluginDevBuildState_PLUGIN_DEV_BUILD_STATE_UNSPECIFIED,
	plugin.DevBuildRunning: v1.PluginDevBuildState_PLUGIN_DEV_BUILD_STATE_RUNNING,
	plugin.DevBuildOK:      v1.PluginDevBuildState_PLUGIN_DEV_BUILD_STATE_OK,
	plugin.DevBuildFailed:  v1.PluginDevBuildState_PLUGIN_DEV_BUILD_STATE_FAILED,
}

func pluginLogLineToProto(l plugin.LogLine) *v1.PluginLogLine {
	return &v1.PluginLogLine{Seq: l.Seq, Time: timestamppb.New(l.Time), Source: l.Source, Level: l.Level, Text: l.Text}
}

func pluginError(err error) error {
	code := connect.CodeInternal
	switch {
	case errors.Is(err, plugin.ErrNotFound):
		code = connect.CodeNotFound
	case errors.Is(err, plugin.ErrInvalidArgument):
		code = connect.CodeInvalidArgument
	case errors.Is(err, plugin.ErrPreferencesFull):
		code = connect.CodeResourceExhausted
	case errors.Is(err, plugin.ErrPluginRefused):
		code = connect.CodeAborted
	case errors.Is(err, plugin.ErrFailedPrecondition), errors.Is(err, plugin.ErrDevBuildFailed):
		code = connect.CodeFailedPrecondition
	case errors.Is(err, plugin.ErrClosed), errors.Is(err, plugin.ErrUnavailable):
		code = connect.CodeUnavailable
	case errors.Is(err, context.Canceled):
		code = connect.CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		code = connect.CodeDeadlineExceeded
	}
	return connect.NewError(code, err)
}
