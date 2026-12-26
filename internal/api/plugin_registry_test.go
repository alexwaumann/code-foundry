package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// installFake is plugintest.Fake plus the registry half (plugin.Installer).
type installFake struct {
	*plugintest.Fake
	browse plugin.BrowseResult
	got    []any
}

func (f *installFake) Browse(_ context.Context, refresh bool) (plugin.BrowseResult, error) {
	f.got = append(f.got, refresh)
	return f.browse, nil
}

func (f *installFake) Install(_ context.Context, req plugin.InstallRequest) (plugin.InstallResult, error) {
	f.got = append(f.got, req)
	p := helloPlugin()
	return plugin.InstallResult{Plugin: p, Kind: plugin.KindRegistry, Source: "https://github.com/o/reg", Version: "0.1.0", Changed: true, Warnings: []string{"w"}}, nil
}

func (f *installFake) Update(_ context.Context, name string, check, refresh bool) ([]plugin.PluginUpdate, error) {
	f.got = append(f.got, []any{name, check, refresh})
	return []plugin.PluginUpdate{
		{Name: "hello", Current: "0.1.0", Version: "0.2.0", Registry: "r", Updated: true},
		{Name: "other", Current: "1.0.0", Version: "2.0.0", Registry: "r2", InstalledFrom: "o/reg"},
		{Name: "needy", Current: "1.2.0", Version: "1.4.0", Registry: "r", NeedsHost: "0.31.0", Host: "0.29.2"},
	}, nil
}

func (f *installFake) UpdateAsked(ctx context.Context, name string, asked map[string]string) ([]plugin.PluginUpdate, error) {
	f.got = append(f.got, asked)
	return f.Update(ctx, name, false, false)
}

func (f *installFake) Uninstall(_ context.Context, name string, purge bool) (plugin.UninstallResult, error) {
	f.got = append(f.got, []any{name, purge})
	return plugin.UninstallResult{Removed: "/p/hello", Purged: []string{"its logs"}}, nil
}

func newRegistryServer(t *testing.T, store plugin.Store) (*Plugin, codefoundryv1connect.PluginServiceClient) {
	t.Helper()
	h := NewPlugin(store)
	route := h.Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return h, codefoundryv1connect.NewPluginServiceClient(srv.Client(), srv.URL)
}

func TestPluginRegistryService(t *testing.T) {
	ctx := context.Background()
	installed := helloPlugin()
	installed.Installed = &plugin.InstallRecord{Kind: plugin.KindRegistry, Source: "https://github.com/o/reg", Version: "0.1.0", SHA256: "abc", InstalledAt: time.Unix(10, 0)}
	installed.Update = &plugin.UpdateOffer{Version: "0.2.0", Registry: "https://github.com/o/reg"}
	f := &installFake{Fake: plugintest.New(nil), browse: plugin.BrowseResult{
		Entries: []plugin.BrowseEntry{{Entry: registry.Entry{
			Name: "hello", DisplayName: "Hello", Version: "0.2.0", Repo: "o/hello", Protocol: 2, Registry: "https://github.com/o/reg",
			Artifacts: map[string]registry.Artifact{registry.Platform(): {URL: "https://x/h.tgz", SHA256: "s"}, "linux/riscv": {URL: "u", SHA256: "t"}},
		}, Installed: &installed, Relation: plugin.RelationUpdate}, {Entry: registry.Entry{
			// Newer than what is installed, but another registry's: no update.
			Name: "other", Version: "9.0.0", Protocol: 2, Registry: "http://127.0.0.1:9/index.json",
		}, Installed: &installed, Relation: plugin.RelationOtherSource, InstalledFrom: "o/reg"}, {Entry: registry.Entry{
			// Its own source's update, but it needs a newer Code Foundry: no update.
			Name: "needy", Version: "1.4.0", MinHostVersion: "0.31.0", Protocol: 2, Registry: "https://github.com/o/reg",
		}, Installed: &installed, Relation: plugin.RelationUpdate, NeedsUpdate: plugin.NeedsAppUpdate, NeedsHost: "0.31.0", Host: "0.29.2"}},
		Registries: []registry.Status{{URL: "https://github.com/o/reg", Plugins: 1, Cached: true, FetchedAt: time.Unix(20, 0)}},
	}}
	f.Put(installed)
	h, _ := newRegistryServer(t, f)

	br, err := h.Browse(ctx, connect.NewRequest(&v1.BrowsePluginsRequest{Refresh: true}))
	if err != nil {
		t.Fatal(err)
	}
	e := br.Msg.GetEntries()[0]
	if br.Msg.GetPlatform() != registry.Platform() || e.GetName() != "hello" || !e.GetAvailable() || !e.GetUpdateAvailable() ||
		e.GetInstalled().GetVersion() != "0.1.0" || len(e.GetArtifacts()) != 2 || e.GetArtifacts()[0].GetPlatform() != registry.Platform() {
		t.Errorf("entry = %v", e)
	}
	if e.GetRelation() != v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_UPDATE || e.GetInstalledFrom() != "" {
		t.Errorf("relation = %v from %q", e.GetRelation(), e.GetInstalledFrom())
	}
	if o := br.Msg.GetEntries()[1]; o.GetRelation() != v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_OTHER_SOURCE ||
		o.GetUpdateAvailable() || o.GetInstalledFrom() != "o/reg" {
		t.Errorf("other source entry = %v", o)
	}
	if n := br.Msg.GetEntries()[2]; n.GetUpdateAvailable() || n.GetMinHostVersion() != "0.31.0" || n.GetNeedsUpdate() != v1.PluginUpdateNeed_PLUGIN_UPDATE_NEED_APP ||
		n.GetNeedsHost().GetVersion() != "1.4.0" || n.GetNeedsHost().GetMinHostVersion() != "0.31.0" || n.GetNeedsHost().GetHostVersion() != "0.29.2" {
		t.Errorf("entry needing a newer Code Foundry = %v", n)
	}
	if br.Msg.GetEntries()[0].GetNeedsHost() != nil || br.Msg.GetEntries()[0].GetNeedsUpdate() != v1.PluginUpdateNeed_PLUGIN_UPDATE_NEED_UNSPECIFIED {
		t.Errorf("entry needs host = %v", br.Msg.GetEntries()[0].GetNeedsHost())
	}
	if r := br.Msg.GetRegistries()[0]; !r.GetCached() || r.GetPlugins() != 1 || r.GetFetchedAt().AsTime().Unix() != 20 {
		t.Errorf("registry = %v", r)
	}
	// The plugin carries its install record and offer.
	list, _ := h.List(ctx, connect.NewRequest(&v1.ListPluginsRequest{}))
	p := list.Msg.GetPlugins()[0]
	if p.GetInstall().GetKind() != "registry" || p.GetInstall().GetSha256() != "abc" || !p.GetUpdateAvailable() || p.GetUpdateVersion() != "0.2.0" {
		t.Errorf("plugin = %v", p)
	}
	ins, err := h.Install(ctx, command.InstallPluginParams{Ref: "hello", Enable: true, Consent: true, Force: true, Refresh: true})
	if err != nil || ins.Version != "0.1.0" || !ins.Changed || ins.Kind != "registry" || ins.Warnings[0] != "w" {
		t.Errorf("install = %v, %v", ins, err)
	}
	if got := f.got[1].(plugin.InstallRequest); got != (plugin.InstallRequest{Ref: "hello", Enable: true, Consent: true, Force: true, Refresh: true}) {
		t.Errorf("install request = %+v", got)
	}
	up, err := h.Update(ctx, "hello", true, false)
	if err != nil || !up[0].Updated ||
		up[1].InstalledFrom != "o/reg" || up[2].NeedsHost != "0.31.0" || up[2].HostVersion != "0.29.2" {
		t.Errorf("update = %v, %v", up, err)
	}
	un, err := h.Uninstall(ctx, "hello", true)
	if err != nil || un.Removed != "/p/hello" || un.Purged[0] != "its logs" {
		t.Errorf("uninstall = %v, %v", un, err)
	}

	// A store without the registry half answers Unimplemented.
	plain, _ := newRegistryServer(t, plugintest.New(nil))
	if _, err := plain.Browse(ctx, connect.NewRequest(&v1.BrowsePluginsRequest{})); connect.CodeOf(err) != connect.CodeUnimplemented {
		t.Errorf("plain browse err = %v", err)
	}
}

func TestRegistryEventsToProto(t *testing.T) {
	ev := pluginEventToProto(plugin.InstallProgress{Ref: "hello", Name: "hello", Version: "0.1.0", Phase: plugin.InstallVerifying, Message: "m", Bytes: 3})
	if p := ev.GetInstallProgress(); p.GetPhase() != v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_VERIFYING || p.GetBytes() != 3 || p.GetName() != "hello" {
		t.Errorf("progress = %v", ev)
	}
	if ev := pluginEventToProto(plugin.RegistryChanged{Epoch: 4}); ev.GetRegistryEpoch() != 4 {
		t.Errorf("registry = %v", ev)
	}
}

// A held update (one needing a newer Code Foundry) is no update: the plugin carries why.
func TestHeldUpdateToProto(t *testing.T) {
	p := helloPlugin()
	p.Manifest.MinHostVersion = "0.20.0"
	p.HeldUpdate = &plugin.HeldUpdate{UpdateOffer: plugin.UpdateOffer{Version: "1.4.0", Registry: "r", MinHost: "0.31.0"}, Host: "0.29.2", NeedsHost: "0.31.0"}
	out := pluginToProto(p)
	h := out.GetHeldUpdate()
	if out.GetUpdateAvailable() || out.GetMinHostVersion() != "0.20.0" || h.GetVersion() != "1.4.0" || h.GetMinHostVersion() != "0.31.0" || h.GetHostVersion() != "0.29.2" {
		t.Errorf("plugin = %v", out)
	}
	if pluginToProto(helloPlugin()).GetHeldUpdate() != nil {
		t.Error("held update without one")
	}
}

// A view's built-in surface names no show command, since the app's command for the view opens it;
// its package's other surfaces keep theirs.
func TestBuiltInSurfaceShowsNoCommand(t *testing.T) {
	p := helloPlugin()
	p.Manifest.Surfaces = append(p.Manifest.Surfaces, pluginsdk.SurfaceSpec{ID: "detail", Title: "Detail", Scope: "pr", Provides: "pr"})
	p.BuiltIn = map[string]string{"detail": "pr"}
	out := pluginToProto(p).GetSurfaces()
	if len(out) != 2 || out[0].GetShowCommand() != "plugin.hello.show.main" || out[1].GetShowCommand() != "" || out[1].GetBuiltInFor() != "pr" {
		t.Errorf("surfaces = %v", out)
	}
}
