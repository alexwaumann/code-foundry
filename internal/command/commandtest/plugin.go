package commandtest

import (
	"context"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// Plugin is a fake command.PluginBackend over Plugins. Every call is recorded; Err, when
// set, is returned by every call. Enable and Dev answer needs_consent while the plugin's
// needs_consent is set and consent is not given; with consent they enable it.
type Plugin struct {
	Calls
	Err     error
	Plugins []*v1.Plugin
	// PluginsDir is the plugins folder List answers.
	PluginsDir string
	// Lines is what Logs returns.
	Lines []*v1.PluginLogLine
	// Secrets is what ListSecrets returns.
	Secrets []*v1.PluginSecret
	// Envs is what Environment returns.
	Envs []*v1.PluginEnvironment
	// DevErrs fails Dev for a folder, as one that is gone or whose manifest does not read.
	DevErrs map[string]error
}

var _ command.PluginBackend = (*Plugin)(nil)

func (f *Plugin) do(m any) error {
	f.record(m)
	return f.Err
}

func (f *Plugin) find(name string) (*v1.Plugin, error) {
	i := slices.IndexFunc(f.Plugins, func(p *v1.Plugin) bool { return p.GetName() == name })
	if i < 0 {
		return nil, connect.NewError(connect.CodeNotFound, nil)
	}
	return f.Plugins[i], nil
}

// List returns Plugins.
func (f *Plugin) List(_ context.Context, r *connect.Request[v1.ListPluginsRequest]) (*connect.Response[v1.ListPluginsResponse], error) {
	if err := f.do(r.Msg); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.ListPluginsResponse{Plugins: f.Plugins, PluginsDir: f.PluginsDir}), nil
}

func (f *Plugin) enable(p *v1.Plugin, consent bool) (*v1.Plugin, bool) {
	if p.GetNeedsConsent() && !consent {
		return p, true
	}
	p.Enabled, p.NeedsConsent, p.State = true, false, v1.PluginState_PLUGIN_STATE_RUNNING
	return p, false
}

// EnablePlugin is a call of Plugin.Enable.
type EnablePlugin struct {
	Name          string
	Consent       bool
	ConsentDigest string
}

// Enable enables the plugin (see Plugin).
func (f *Plugin) Enable(_ context.Context, name string, consent bool, consentDigest string) (*command.EnablePluginResult, error) {
	if err := f.do(EnablePlugin{name, consent, consentDigest}); err != nil {
		return nil, err
	}
	p, err := f.find(name)
	if err != nil {
		return nil, err
	}
	p, needs := f.enable(p, consent)
	return &command.EnablePluginResult{Plugin: p, NeedsConsent: needs, ConsentText: p.GetConsentText()}, nil
}

// DisablePlugin is a call of Plugin.Disable.
type DisablePlugin struct {
	Name string
}

// Disable disables the plugin.
func (f *Plugin) Disable(_ context.Context, name string) (*v1.Plugin, error) {
	if err := f.do(DisablePlugin{name}); err != nil {
		return nil, err
	}
	p, err := f.find(name)
	if err != nil {
		return nil, err
	}
	p.Enabled, p.State = false, v1.PluginState_PLUGIN_STATE_DISABLED
	return p, nil
}

// RestartPlugin is a call of Plugin.Restart.
type RestartPlugin struct {
	Name string
}

// Restart answers the plugin running.
func (f *Plugin) Restart(_ context.Context, name string) (*v1.Plugin, error) {
	if err := f.do(RestartPlugin{name}); err != nil {
		return nil, err
	}
	p, err := f.find(name)
	if err != nil {
		return nil, err
	}
	p.State = v1.PluginState_PLUGIN_STATE_RUNNING
	return p, nil
}

// SetPluginSkill is a call of Plugin.SetSkill.
type SetPluginSkill struct {
	Name, Skill string
	Enabled     bool
}

// SetSkill sets the switch of the plugin's skill of that name; one it lacks is not found.
func (f *Plugin) SetSkill(_ context.Context, name, skillName string, enabled bool) (*v1.Plugin, error) {
	if err := f.do(SetPluginSkill{name, skillName, enabled}); err != nil {
		return nil, err
	}
	p, err := f.find(name)
	if err != nil {
		return nil, err
	}
	skill := strings.TrimPrefix(skillName, "/")
	i := slices.IndexFunc(p.GetSkills(), func(s *v1.PluginSkill) bool { return s.GetName() == skill })
	if i < 0 {
		return nil, connect.NewError(connect.CodeNotFound, nil)
	}
	p.Skills[i].Enabled = enabled
	return p, nil
}

// Dev enables the first plugin whose dev_path is the request's path.
func (f *Plugin) Dev(_ context.Context, params command.DevPluginParams) (*command.DevPluginResult, error) {
	if err := f.do(params); err != nil {
		return nil, err
	}
	if err := f.DevErrs[params.Path]; err != nil {
		return nil, err
	}
	i := slices.IndexFunc(f.Plugins, func(p *v1.Plugin) bool { return p.GetDevPath() == params.Path })
	if i < 0 {
		return nil, connect.NewError(connect.CodeInvalidArgument, nil)
	}
	p := f.Plugins[i]
	if params.DryRun {
		return &command.DevPluginResult{Plugin: p, NeedsConsent: p.GetNeedsConsent(), ConsentText: p.GetConsentText(), Consent: p.GetConsent()}, nil
	}
	p, needs := f.enable(p, params.Consent)
	return &command.DevPluginResult{Plugin: p, NeedsConsent: needs, ConsentText: p.GetConsentText(), Consent: p.GetConsent()}, nil
}

// ReloadPlugins is a call of Plugin.Reload.
type ReloadPlugins struct{}

// Reload records the call.
func (f *Plugin) Reload(_ context.Context) error {
	return f.do(ReloadPlugins{})
}

// Logs returns Lines.
func (f *Plugin) Logs(_ context.Context, r *connect.Request[v1.PluginLogsRequest]) (*connect.Response[v1.PluginLogsResponse], error) {
	if err := f.do(r.Msg); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.PluginLogsResponse{Lines: f.Lines, Path: "/logs/" + r.Msg.GetName() + ".log"}), nil
}

// ListSecrets returns Secrets.
func (f *Plugin) ListSecrets(_ context.Context, r *connect.Request[v1.ListPluginSecretsRequest]) (*connect.Response[v1.ListPluginSecretsResponse], error) {
	if err := f.do(r.Msg); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.ListPluginSecretsResponse{Secrets: f.Secrets}), nil
}

// DeletePluginSecret is a call of Plugin.DeleteSecret.
type DeletePluginSecret struct {
	Name, Key string
}

// DeleteSecret records the call.
func (f *Plugin) DeleteSecret(_ context.Context, name, key string) error {
	return f.do(DeletePluginSecret{name, key})
}

// Environment returns Envs, or the one whose plugin is the request's name.
func (f *Plugin) Environment(_ context.Context, r *connect.Request[v1.PluginEnvironmentRequest]) (*connect.Response[v1.PluginEnvironmentResponse], error) {
	if err := f.do(r.Msg); err != nil {
		return nil, err
	}
	out := &v1.PluginEnvironmentResponse{}
	for _, e := range f.Envs {
		if r.Msg.GetName() == "" || e.GetPlugin() == r.Msg.GetName() {
			out.Environments = append(out.Environments, e)
		}
	}
	return connect.NewResponse(out), nil
}
