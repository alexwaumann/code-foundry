package commandtest

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// PluginRegistry is a fake command.PluginRegistryBackend: Browse answers BrowseRes,
// Install InstallRes, Update UpdateRes, Uninstall UninstallRes. Every call is recorded;
// Err, when set, is returned by every call.
type PluginRegistry struct {
	Calls
	Err          error
	BrowseRes    *v1.BrowsePluginsResponse
	InstallRes   *command.InstallPluginResult
	UpdateRes    []command.PluginUpdate
	UninstallRes *command.UninstallPluginResult
}

var _ command.PluginRegistryBackend = (*PluginRegistry)(nil)

// answer records req and returns res (an empty one for nil), or Err.
func answer[T any](f *PluginRegistry, req any, res *T) (*T, error) {
	f.record(req)
	if f.Err != nil {
		return nil, f.Err
	}
	if res == nil {
		res = new(T)
	}
	return res, nil
}

// Browse returns BrowseRes.
func (f *PluginRegistry) Browse(_ context.Context, r *connect.Request[v1.BrowsePluginsRequest]) (*connect.Response[v1.BrowsePluginsResponse], error) {
	res, err := answer(f, r.Msg, f.BrowseRes)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(res), nil
}

// Install returns InstallRes.
func (f *PluginRegistry) Install(_ context.Context, p command.InstallPluginParams) (*command.InstallPluginResult, error) {
	return answer(f, p, f.InstallRes)
}

// UpdatePlugins is a call of Plugin.Update.
type UpdatePlugins struct {
	Name           string
	Check, Refresh bool
}

// Update returns UpdateRes.
func (f *PluginRegistry) Update(_ context.Context, name string, check, refresh bool) ([]command.PluginUpdate, error) {
	f.record(UpdatePlugins{name, check, refresh})
	if f.Err != nil {
		return nil, f.Err
	}
	return f.UpdateRes, nil
}

// UninstallPlugin is a call of Plugin.Uninstall.
type UninstallPlugin struct {
	Name  string
	Purge bool
}

// Uninstall returns UninstallRes.
func (f *PluginRegistry) Uninstall(_ context.Context, name string, purge bool) (*command.UninstallPluginResult, error) {
	return answer(f, UninstallPlugin{name, purge}, f.UninstallRes)
}
