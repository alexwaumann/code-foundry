package api

import (
	"context"
	"errors"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/shot"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Plugin implements codefoundryv1connect.PluginServiceHandler over a plugin.Store.
type Plugin struct {
	store    plugin.Store
	surfaces plugin.Surfaces    // nil: a plugin's view, GetSurface and Act are unimplemented
	shots    *shot.Broker       // nil: ShotSurface is unimplemented (WithShots)
	fetch    *proxyfetch.Client // ProxyFetch's client (WithFetch)
	beat     time.Duration      // a plugin view's heartbeat interval; zero is HeartbeatInterval
	// The plugins dir and the parent of the data dirs, as List reports them (WithDirs).
	pluginsDir, dataDir string
	// The pages that the window shows, for a page's own read ahead (WithPages).
	pages *Page
}

var _ codefoundryv1connect.PluginServiceHandler = (*Plugin)(nil)

// NewPlugin returns a PluginService handler. b must be the bus the store publishes
// plugin.Event on.
func NewPlugin(store plugin.Store) *Plugin { return &Plugin{store: store} }

// WithPages is the pages that PrefetchResource reads ahead for, when the window names one.
func (h *Plugin) WithPages(pages *Page) *Plugin {
	h.pages = pages
	return h
}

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
func (h *Plugin) Enable(ctx context.Context, name string, consent bool, consentDigest string) (*command.EnablePluginResult, error) {
	var res plugin.EnableResult
	var err error
	if d := consentDigest; d != "" && consent {
		res, err = h.store.EnableShown(ctx, name, d)
	} else {
		res, err = h.store.Enable(ctx, name, consent)
	}
	if err != nil {
		return nil, pluginError(err)
	}
	return &command.EnablePluginResult{
		Plugin: pluginToProto(res.Plugin), NeedsConsent: res.NeedsConsent, ConsentText: res.Consent,
	}, nil
}

// Disable stops a plugin.
func (h *Plugin) Disable(ctx context.Context, name string) (*v1.Plugin, error) {
	p, err := h.store.Disable(ctx, name)
	if err != nil {
		return nil, pluginError(err)
	}
	return pluginToProto(p), nil
}

// SetSkill turns one of a plugin's skills on or off.
func (h *Plugin) SetSkill(ctx context.Context, name, skillName string, enabled bool) (*v1.Plugin, error) {
	p, err := h.store.SetSkill(ctx, name, skillName, enabled)
	if err != nil {
		return nil, pluginError(err)
	}
	return pluginToProto(p), nil
}

// Restart starts a plugin afresh.
func (h *Plugin) Restart(ctx context.Context, name string) (*v1.Plugin, error) {
	p, err := h.store.Restart(ctx, name)
	if err != nil {
		return nil, pluginError(err)
	}
	return pluginToProto(p), nil
}

// Dev links a plugin folder and enables it.
func (h *Plugin) Dev(ctx context.Context, p command.DevPluginParams) (*command.DevPluginResult, error) {
	var res plugin.EnableResult
	var err error
	if d := p.ConsentDigest; d != "" && p.Consent && !p.DryRun {
		res, err = h.store.DevShown(ctx, p.Path, d, p.Force)
	} else {
		res, err = h.store.Dev(ctx, p.Path, p.Consent, p.DryRun, p.Force)
	}
	if err != nil {
		return nil, pluginError(err)
	}
	if !p.DryRun && !res.NeedsConsent && (p.Watch != nil || p.Build != "") {
		on := res.Plugin.DevWatch
		if p.Watch != nil {
			on = *p.Watch
		}
		if res.Plugin, err = h.store.SetDevWatch(ctx, res.Plugin.Name, on, p.Build); err != nil {
			return nil, pluginError(err)
		}
	}
	return &command.DevPluginResult{
		Plugin: pluginToProto(res.Plugin), NeedsConsent: res.NeedsConsent, ConsentText: res.Consent,
		Consent: consentToProto(res.NeedsConsent, res.ConsentParts), RemovedThreadIDs: res.RemovedThreads,
	}, nil
}

// Reload rescans the plugins directory.
func (h *Plugin) Reload(ctx context.Context) error {
	if err := h.store.Reload(ctx); err != nil {
		return pluginError(err)
	}
	return nil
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
func (h *Plugin) DeleteSecret(ctx context.Context, name, key string) error {
	if err := h.store.DeleteSecret(ctx, name, key); err != nil {
		return pluginError(err)
	}
	return nil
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

// consentToProto is the consent question in parts, nil when none is asked.
func consentToProto(asks bool, c plugin.Consent) *v1.PluginConsent {
	if !asks {
		return nil
	}
	return &v1.PluginConsent{
		Name: c.Name, Version: c.Version, Source: c.Source, Program: c.Program,
		Skills: int32(c.Skills), Takeover: c.Takeover,
	}
}

func pluginToProto(p plugin.Plugin) *v1.Plugin {
	// A manifest that was made for another protocol, or refused for a typo, may have words this
	// one has none for: what uses them is left out, and the rest, with the plugin's name, version
	// and what is wrong, is shown. One that loaded has no such words.
	mf := plugin.Supported(p.Manifest)
	out := &v1.Plugin{
		Name: p.Name, DisplayName: p.DisplayName(), Version: mf.Version, Description: mf.Description,
		State: pluginStates[p.State], NeedsUpdate: updateNeeds[p.NeedsUpdate], Enabled: p.Enabled,
		Dev: p.Dev, DevPath: p.DevPath, Dir: p.Dir, LastError: p.LastError, Issues: p.Issues,
		ConsentedAt: timestamp(p.ConsentedAt), NeedsConsent: p.NeedsConsent, ConsentText: p.Consent,
		Consent: consentToProto(p.NeedsConsent, p.ConsentParts), Pid: int32(p.PID), StartedAt: timestamp(p.StartedAt),
		NextRestartAt: timestamp(p.NextRestartAt), Restarts: int32(p.Restarts), Protocol: int32(p.Protocol),
		LogPath: p.LogPath, MinHostVersion: mf.MinHostVersion,
		BackgroundTabs: p.BackgroundTabs(), BuiltIn: len(p.BuiltIn) > 0,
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
		scope := s.Scope
		if scope == "" {
			scope = pluginsdk.ScopeThread
		}
		// A view's built-in has no show command of its own (Manager.showCommands).
		show := plugin.ShowCommand(p.Name, s.ID)
		if p.BuiltIn[s.ID] != "" {
			show = ""
		}
		out.Surfaces = append(out.Surfaces, &v1.PluginSurface{Id: s.ID, Title: s.Title, Icon: s.Icon, Scope: string(scope),
			Provides: s.Provides, When: s.When, ShowCommand: show, Kind: plugin.SurfaceKind(p.Name, s.ID),
			BuiltInFor: p.BuiltIn[s.ID], Files: s.Files, FilesPattern: hostkit.FileGlobsPattern(s.Files), Gallery: s.Gallery})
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
		return tooLarge(err)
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
	return refuse.Connect(code, err)
}
