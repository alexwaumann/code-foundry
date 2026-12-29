package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/pack"
)

func newSurfaceServer(t *testing.T) (*Plugin, *plugintest.Surfaces, codefoundryv1connect.PluginServiceClient) {
	t.Helper()
	b := bus.New()
	fake, surfaces := plugintest.New(b), plugintest.NewSurfaces()
	h := NewPlugin(fake).WithSurfaces(surfaces)
	h.beat = 50 * time.Millisecond
	route := h.Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return h, surfaces, codefoundryv1connect.NewPluginServiceClient(srv.Client(), srv.URL)
}

// pageBridge is PageService for h's pages, as the window calls it.
func pageBridge(t *testing.T, h *Plugin) codefoundryv1connect.PageServiceClient {
	t.Helper()
	route := NewPage(nil, "", nil).WithPlugins(h).Route()
	srv := httptest.NewServer(asWindow(route.Handler))
	t.Cleanup(srv.Close)
	return codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
}

// surfaceViews is PageService for h's views, as the CLI calls it: not the window.
func surfaceViews(t *testing.T, h *Plugin) codefoundryv1connect.PageServiceClient {
	t.Helper()
	route := NewPage(nil, "", nil).WithPlugins(h).Route()
	srv := httptest.NewUnstartedServer(route.Handler)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
}

// openView is the request that opens a plugin's view.
func openView(ref *v1.SurfaceRef) *connect.Request[v1.OpenPageRequest] {
	return connect.NewRequest(&v1.OpenPageRequest{Page: &v1.OpenPageRequest_Plugin{Plugin: ref}})
}

// pluginRef names a plugin's page as the window does.
func pluginRef(instance, binding string, version uint64) *v1.PageRef {
	return &v1.PageRef{Page: &v1.PageRef_Plugin{Plugin: &v1.PluginPageRef{Instance: instance, Binding: binding, Version: version}}}
}

var helloRef = &v1.SurfaceRef{Plugin: "hello", Surface: "main", Context: &v1.UiContext{ActiveThreadId: "s-1"}}

func TestPluginListSurfaceAvailability(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	p := helloPlugin()
	p.Enabled = true
	h.store.(*plugintest.Fake).Put(p)
	surfaces.Why = "it shows a thread"
	list, err := h.List(context.Background(), connect.NewRequest(&v1.ListPluginsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	s := list.Msg.GetPlugins()[0].GetSurfaces()[0]
	if s.GetAvailable() || s.GetUnavailableReason() != "it shows a thread" || s.GetShowCommand() != "plugin.hello.show.main" ||
		s.GetKind() != "plugin.hello.main" || s.GetScope() != "thread" {
		t.Errorf("surface %v", s)
	}
	surfaces.Unknown = map[string]bool{"hello/main": true}
	list, _ = h.List(context.Background(), connect.NewRequest(&v1.ListPluginsRequest{}))
	if s := list.Msg.GetPlugins()[0].GetSurfaces()[0]; s.GetAvailable() || !s.GetUnknown() {
		t.Errorf("a clause not known yet: %v", s)
	}
	surfaces.Available["hello/main"] = true
	list, _ = h.List(context.Background(), connect.NewRequest(&v1.ListPluginsRequest{Context: &v1.UiContext{ActiveThreadId: "s-1"}}))
	if s := list.Msg.GetPlugins()[0].GetSurfaces()[0]; !s.GetAvailable() {
		t.Errorf("surface %v", s)
	}
}

func TestOpenAPluginsView(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	c := surfaceViews(t, h)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := c.Open(ctx, openView(helloRef)); err != nil {
		t.Fatal(err)
	}
	surfaces.Available["hello/main"] = true
	stream, err := c.Open(ctx, openView(helloRef))
	if err != nil {
		t.Fatal(err)
	}
	for surfaces.Watches() == 0 {
		time.Sleep(5 * time.Millisecond)
	}
	if ref := surfaces.Refs()[0]; ref.Context.ActiveThreadID != "s-1" || ref.Plugin != "hello" {
		t.Errorf("ref %+v", ref)
	}
	key := "hello/main/thread:s-1"
	surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive}})
	surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 3, JSON: []byte(`{"key":"runs"}`)}})
	surfaces.Push(plugin.SurfaceUpdate{Toast: &plugin.SurfaceToast{Instance: key, Level: "error", Text: "boom"}})
	var got []string
	beats := 0
	for (len(got) < 3 || beats == 0) && stream.Receive() {
		m := stream.Msg().GetPlugin()
		switch {
		case m.GetState() != nil:
			got = append(got, "state "+m.GetState().GetPhase().String())
		case m.GetView() != nil:
			got = append(got, fmt.Sprintf("view %d %s", m.GetView().GetVersion(), m.GetView().GetPageJson()))
		case m.GetToast() != nil:
			got = append(got, "toast "+m.GetToast().GetText())
		case stream.Msg().GetHeartbeat() != nil:
			beats++
		}
	}
	want := fmt.Sprint([]string{"state SURFACE_PHASE_LIVE", `view 3 {"key":"runs"}`, "toast boom"})
	if fmt.Sprint(got) != want {
		t.Errorf("got %q\nwant %q", got, want)
	}
}

func TestGetSurfaceAndAct(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	key := "hello/main/thread:s-1"
	go func() {
		for surfaces.Watches() == 0 {
			time.Sleep(5 * time.Millisecond)
		}
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseOpening}})
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 1, JSON: []byte(`{"key":"cached"}`)}})
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive}})
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 2, JSON: []byte(`{"key":"runs"}`)}})
	}()
	res, err := h.GetSurface(ctx, command.GetSurfaceParams{Ref: helloRef})
	if err != nil {
		t.Fatal(err)
	}
	if res.View.GetVersion() != 2 || res.State.GetPhase() != v1.SurfacePhase_SURFACE_PHASE_LIVE {
		t.Errorf("get %v", res)
	}

	act, err := h.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: key, Version: 2, Action: "go"}))
	if err != nil || act.Msg.GetVersion() != 2 {
		t.Fatalf("act %v %v", act, err)
	}
	got := surfaces.Acts()[0]
	if got.Instance != key || got.Action != "go" || got.Version != 2 {
		t.Errorf("act request %+v", got)
	}
	surfaces.ActErr = fmt.Errorf("%w: it broke", plugin.ErrPluginRefused)
	if _, err := h.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: key, Action: "go"})); connect.CodeOf(err) != connect.CodeAborted {
		t.Errorf("plugin error: %v", err)
	}
	surfaces.ActErr = fmt.Errorf("%w: gone", plugin.ErrFailedPrecondition)
	if _, err := h.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: key, Action: "go"})); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("precondition: %v", err)
	}
	// The plugin did not answer in time, or stopped while it had the act.
	surfaces.ActErr = fmt.Errorf("plugin hello did not answer within 10s: %w", context.DeadlineExceeded)
	if _, err := h.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: key, Action: "go"})); connect.CodeOf(err) != connect.CodeDeadlineExceeded {
		t.Errorf("timeout: %v", err)
	}
	surfaces.ActErr = fmt.Errorf("plugin hello stopped while handling the action: %w", plugin.ErrUnavailable)
	if _, err := h.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: key, Action: "go"})); connect.CodeOf(err) != connect.CodeUnavailable {
		t.Errorf("stopped: %v", err)
	}
}

// settle_ms waits for the views after the first until none has come for that long.
func TestGetSurfaceSettles(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	key := "hello/main/thread:s-1"
	go func() {
		for surfaces.Watches() == 0 {
			time.Sleep(5 * time.Millisecond)
		}
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive}})
		for v := uint64(1); v <= 3; v++ { // "Loading", then two more 100 ms apart
			surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: v, JSON: []byte(`{"key":"runs"}`)}})
			time.Sleep(100 * time.Millisecond)
		}
	}()
	start := time.Now()
	res, err := h.GetSurface(ctx, command.GetSurfaceParams{Ref: helloRef, SettleMS: 400})
	if err != nil {
		t.Fatal(err)
	}
	if got := res.View.GetVersion(); got != 3 {
		t.Errorf("settled on version %d, want 3", got)
	}
	if d := time.Since(start); d < 600*time.Millisecond {
		t.Errorf("returned after %s: did not wait for quiet", d)
	}
}

func TestSurfacesUnimplemented(t *testing.T) {
	_, h, _ := newPluginServer(t)
	_, err := h.Act(context.Background(), connect.NewRequest(&v1.SurfaceActRequest{}))
	var ce *connect.Error
	if !errors.As(err, &ce) || ce.Code() != connect.CodeUnimplemented {
		t.Errorf("act without surfaces: %v", err)
	}
}

// A plugin restarting (a dev rebuild) is down while it starts: GetSurface waits through
// that for the new process's view instead of returning the old one's cached view.
func TestGetSurfaceWaitsThroughStarting(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	key := "hello/main/thread:s-1"
	go func() {
		for surfaces.Watches() == 0 {
			time.Sleep(5 * time.Millisecond)
		}
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhasePluginDown, PluginState: plugin.StateStarting}})
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 1, JSON: []byte(`{"key":"old"}`)}})
		time.Sleep(50 * time.Millisecond)
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseOpening, Message: "updating", PluginState: plugin.StateRunning}})
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive, PluginState: plugin.StateRunning}})
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 2, JSON: []byte(`{"key":"new"}`)}})
	}()
	res, err := h.GetSurface(ctx, command.GetSurfaceParams{Ref: helloRef})
	if err != nil {
		t.Fatal(err)
	}
	if res.View.GetVersion() != 2 || res.State.GetPhase() != v1.SurfacePhase_SURFACE_PHASE_LIVE {
		t.Errorf("got %v, want the new process's view", res)
	}
}

// A plugin that is down for good (disabled, failed) answers at once, with what is cached.
func TestGetSurfaceDownReturnsCached(t *testing.T) {
	for _, cached := range []bool{true, false} {
		t.Run(fmt.Sprintf("cached %v", cached), func(t *testing.T) { testSurfaceDown(t, cached) })
	}
}

func testSurfaceDown(t *testing.T, cached bool) {
	h, surfaces, _ := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	key := "hello/main/thread:s-1"
	go func() {
		for surfaces.Watches() == 0 {
			time.Sleep(5 * time.Millisecond)
		}
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhasePluginDown, PluginState: plugin.StateFailed}})
		if cached {
			surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 1, JSON: []byte(`{"key":"runs"}`)}})
		}
	}()
	start := time.Now()
	res, err := h.GetSurface(ctx, command.GetSurfaceParams{Ref: helloRef})
	if err != nil {
		t.Fatal(err)
	}
	if (res.View.GetVersion() == 1) != cached || res.State.GetPhase() != v1.SurfacePhase_SURFACE_PHASE_PLUGIN_DOWN || time.Since(start) > 2*time.Second {
		t.Errorf("got %v after %s", res, time.Since(start))
	}
}

// GetSurface and Act settle a watched dev plugin first; a failed build is the answer.
func TestSurfaceDevSettle(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	surfaces.SettleErr = fmt.Errorf("plugin hello: %w: code-foundry plugin logs hello", plugin.ErrDevBuildFailed)
	_, err := h.GetSurface(ctx, command.GetSurfaceParams{Ref: helloRef})
	if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "build failed: code-foundry plugin logs hello") {
		t.Errorf("get: %v", err)
	}
	if _, err := h.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: "hello/main/thread:s-1", Action: "go"})); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("act: %v", err)
	}
	if got := surfaces.Settles(); fmt.Sprint(got) != "[hello hello]" || surfaces.Watches() != 0 || len(surfaces.Acts()) != 0 {
		t.Errorf("settles %v, watches %d, acts %d", got, surfaces.Watches(), len(surfaces.Acts()))
	}
}

func TestExecutablePageStream(t *testing.T) {
	const entry = "ui/board.html"
	v := &plugin.SurfaceView{Instance: "demo/board/global", Version: 7, PreferencesID: "binding", Reads: []string{"thread.list"}, Commands: []string{"pr.merge"},
		PageAssets: &plugin.PageAssets{Entry: entry, Files: map[string]pack.Asset{
			entry: {MIME: "text/html", Data: []byte("board")},
		}}}
	if got := surfaceViewToProto(v); got.PageAssets != nil || got.PreferencesId != "" {
		t.Fatal("attached document or binding to GetSurface")
	}
	got := surfaceUpdateToProto(plugin.SurfaceUpdate{View: v}).GetView()
	if got.Frontend != nil || got.GetPageAssets().GetEntry() != entry ||
		string(got.GetPageAssets().GetFiles()[entry].GetData()) != "board" || got.PreferencesId != "binding" ||
		fmt.Sprint(got.GetPageAssets().GetReads(), got.GetPageAssets().GetCommands()) != "[thread.list] [pr.merge]" {
		t.Fatalf("wrong executable page stream: %v", got)
	}
}

func TestFrontendPageStream(t *testing.T) {
	const key, entry = "demo/main/thread:s-1", "ui/index.html"
	view := &plugin.SurfaceView{Instance: key, Version: 2, PreferencesID: "binding", Frontend: &plugin.FrontendPage{
		PackageSession: "installation",
		Entry:          entry, Files: map[string]pack.Asset{entry: {MIME: "text/html", Data: []byte("hello")}},
		Context: []byte(`{"threadId":"s-1"}`),
	}, Reads: []string{"thread.list"}, Commands: []string{"thread.rename"}}
	if v := surfaceViewToProto(view); v.Frontend != nil || v.PreferencesId != "" {
		t.Fatal("attached page assets or binding to GetSurface")
	}
	streamed := surfaceUpdateToProto(plugin.SurfaceUpdate{View: view}).GetView()
	if streamed.GetPreferencesId() != view.PreferencesID {
		t.Fatal("missing streamed page binding")
	}
	pg := streamed.GetFrontend()
	if strings.Join(pg.GetReads(), ",") != "thread.list" || strings.Join(pg.GetCommands(), ",") != "thread.rename" {
		t.Fatalf("missing frontend grants: %v", pg)
	}
	if pg.GetPackageSession() != "installation" || pg.GetEntry() != entry || string(pg.GetFiles()[entry].GetData()) != "hello" || pg.GetContextJson() != string(view.Frontend.Context) {
		t.Fatalf("page: %v", pg)
	}
}

func TestPageCredential(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	c := pageBridge(t, h)
	const secret = "fake-value"
	surfaces.Credential = func(_ context.Context, req plugin.PageCredentialRequest) (plugin.PageCredentialInfo, error) {
		if req.Binding != "live" || req.Instance != "demo/board/global" || req.Key != "api" || req.Value == nil || *req.Value != secret || req.ExpectedUpdatedAtMS != 12 {
			return plugin.PageCredentialInfo{}, plugin.ErrFailedPrecondition
		}
		return plugin.PageCredentialInfo{Plugin: "demo", BackendAccess: true, UpdatedAtMS: 13}, nil
	}
	value := secret
	req := &v1.PageCredentialRequest{Page: pluginRef("demo/board/global", "live", 0), Key: "api", ExpectedUpdatedAtMs: 12, Value: &value}
	got, err := c.Credential(t.Context(), connect.NewRequest(req))
	if err != nil {
		t.Fatal(err)
	}
	if got.Msg.Plugin != "demo" || got.Msg.UpdatedAtMs != 13 || !got.Msg.BackendAccess || got.Msg.MaxBytes != plugin.MaxSecretBytes || strings.Contains(got.Msg.String(), secret) {
		t.Fatal("invalid editor metadata")
	}
	req.Page = pluginRef("demo/board/global", "retired", 0)
	if _, err := c.Credential(t.Context(), connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
	// The Page trust panel removes an HTML page's key; a plugin's secrets have their own command.
	req.Page, req.Remove = pluginRef("demo/board/global", "live", 0), true
	if _, err := c.Credential(t.Context(), connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatal(err)
	}
}

func TestPagePreferences(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	const key = "demo/main/global"
	var saved string
	surfaces.Preferences = func(instance, id string, state *string) (string, error) {
		if instance != key || id != "binding" {
			return "", plugin.ErrFailedPrecondition
		}
		if state != nil {
			saved = *state
			return "", nil
		}
		return saved, nil
	}
	shared := `{"wrap":true}`
	surfaces.Shared = func(instance, id string, patch *string) (string, error) {
		if instance != key || id != "binding" {
			return "", plugin.ErrFailedPrecondition
		}
		if patch != nil {
			shared = *patch
			return "", nil
		}
		return shared, nil
	}
	c := pageBridge(t, h)
	store := func(binding string, change *v1.PagePreferencesChange) (*connect.Response[v1.StorePageResponse], error) {
		req := &v1.StorePageRequest{Page: pluginRef(key, binding, 0)}
		if change != nil {
			req.Change = &v1.StorePageRequest_Preferences{Preferences: change}
		}
		return c.Store(t.Context(), connect.NewRequest(req))
	}
	state := `{"order":[2,1]}`
	if _, err := store("binding", &v1.PagePreferencesChange{StateJson: &state}); err != nil {
		t.Fatal(err)
	}
	got, err := store("binding", nil)
	if err != nil || got.Msg.StateJson != state || got.Msg.SharedJson != `{"wrap":true}` {
		t.Fatalf("read: %v, %v", got, err)
	}
	// A write changes the one it names.
	patch := `{"wrap":false}`
	if _, err := store("binding", &v1.PagePreferencesChange{SharedJson: &patch}); err != nil || shared != patch || saved != state {
		t.Fatalf("shared %s, own %s, %v", shared, saved, err)
	}
	if _, err := store("stale", nil); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
}

func TestReportPageErrors(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	var got []plugin.PageError
	surfaces.PageErrors = func(instance, binding string, version uint64, errs []plugin.PageError) error {
		if instance != "demo/main/global" || binding != "binding" || version != 7 {
			return plugin.ErrFailedPrecondition
		}
		got = errs
		return nil
	}
	c := pageBridge(t, h)
	req := &v1.ReportPageRequest{Page: pluginRef("demo/main/global", "binding", 7),
		Errors: []*v1.PageError{{Message: "boom", Failed: true, Count: 1}, {Message: "later", Count: 3}}}
	if _, err := c.Report(t.Context(), connect.NewRequest(req)); err != nil {
		t.Fatal(err)
	}
	want := []plugin.PageError{{Message: "boom", Failed: true, Count: 1}, {Message: "later", Count: 3}}
	if !slices.Equal(got, want) {
		t.Errorf("the store was told %+v, want %+v", got, want)
	}
	req.Page = pluginRef("demo/main/global", "binding", 6)
	if _, err := c.Report(t.Context(), connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("a stale report: %v", err)
	}
}

// Only the window relays its pages' calls, so only its act is of a view on screen, whose File tab's
// file is the one it edits (FrontendCall.Window). The same act from a thread or a process on the
// socket is refused before the mount hears of it.
func TestAPluginPageActIsTheWindows(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	cmd := NewCommand(command.NewRegistry()).WithPageReads(NewPage(nil, "", nil).WithPlugins(h))
	var window []string
	surfaces.Call = func(_ context.Context, r plugin.FrontendCall) (plugin.FrontendResult, error) {
		window = append(window, fmt.Sprint(r.Window, " ", r.Tab))
		return plugin.FrontendResult{}, nil
	}
	ref := pluginRef("viewer/file/file:/a", "bound", 1)
	ref.GetPlugin().TabId = "t-1"
	req := connect.NewRequest(&v1.InvokeCommandRequest{Name: "file.write", Page: ref, ArgsJson: `{"path":"/a"}`, Gesture: true})
	for _, by := range []context.Context{
		capability.WithCaller(t.Context(), capability.Caller{Agent: true, Thread: "s-1"}),
		t.Context(),
	} {
		if _, err := cmd.Invoke(by, req); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("not the window: %v", err)
		}
	}
	if _, err := cmd.Invoke(capability.WithCaller(t.Context(), capability.Caller{Window: true}), req); err != nil {
		t.Fatal(err)
	}
	if want := []string{"true t-1"}; !slices.Equal(window, want) {
		t.Errorf("the calls were the window's: %v, want %v", window, want)
	}
}

// The window reads ahead for a tab it is about to open, as the user in that tab's thread. A thread
// or another process on the socket reads through its own reads, and is refused.
func TestPrefetchResourceIsTheWindows(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	var asked []plugin.DataCall
	surfaces.Prefetch = func(_ context.Context, c plugin.DataCall) error {
		asked = append(asked, c)
		return nil
	}
	req := connect.NewRequest(&v1.PrefetchResourceRequest{Resource: "pr.get", ArgsJson: `{"repo":"o/r","number":7}`, ThreadId: "s-1"})
	for _, by := range []context.Context{
		capability.WithCaller(t.Context(), capability.Caller{Agent: true, Thread: "s-1"}),
		t.Context(),
	} {
		if _, err := h.PrefetchResource(by, req); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("not the window: %v", err)
		}
	}
	if _, err := h.PrefetchResource(capability.WithCaller(t.Context(), capability.Caller{Window: true}), req); err != nil {
		t.Fatal(err)
	}
	if want := []plugin.DataCall{{Resource: "pr.get", Args: `{"repo":"o/r","number":7}`, Thread: "s-1"}}; !reflect.DeepEqual(asked, want) {
		t.Errorf("prefetched %+v, want %+v", asked, want)
	}
}

// The window's watch of a view names its tab, which nobody else's does, and the refusal of a
// file that the user has not shown there says so, for the window to offer it; of one that the
// user may not show, that it is never shown.
func TestOpenAViewOfAFileNotShown(t *testing.T) {
	surfaces := plugintest.NewSurfaces()
	route := NewPage(nil, "", nil).WithPlugins(NewPlugin(plugintest.New(bus.New())).WithSurfaces(surfaces)).Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Test-Window") != "" {
			r = r.WithContext(capability.WithCaller(r.Context(), capability.Caller{Window: true}))
		}
		route.Handler.ServeHTTP(w, r)
	}))
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	c := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)

	var tabs []string
	surfaces.Refuse = func(ref plugin.SurfaceRef) error {
		tabs = append(tabs, ref.Tab)
		switch ref.Target {
		case "file:/h/.npmrc":
			return plugin.ErrNotShown
		case "file:/h/.ssh/id_ed25519":
			return plugin.ErrNeverShown
		}
		return fmt.Errorf("%w: no such file", plugin.ErrFailedPrecondition)
	}
	watch := func(target string, window bool) error {
		t.Helper()
		req := openView(&v1.SurfaceRef{Plugin: "viewer", Surface: "file", Target: target, TabId: "t-1"})
		if window {
			req.Header().Set("X-Test-Window", "1")
		}
		stream, err := c.Open(t.Context(), req)
		if err != nil {
			return err
		}
		for stream.Receive() {
		}
		return stream.Err()
	}
	// The detail that the refusal carries: "not" (FileNotShown), "never" (FileNeverShown) or "".
	detail := func(err error) string {
		var ce *connect.Error
		if !errors.As(err, &ce) || ce.Code() != connect.CodeFailedPrecondition {
			t.Fatalf("not a refusal: %v", err)
		}
		var out []string
		for _, d := range ce.Details() {
			switch v, _ := d.Value(); v.(type) {
			case *v1.FileNotShown:
				out = append(out, "not")
			case *v1.FileNeverShown:
				out = append(out, "never")
			}
		}
		return strings.Join(out, ",")
	}
	if got := detail(watch("file:/h/.npmrc", true)); got != "not" {
		t.Errorf("a file not shown: %q", got)
	}
	if got := detail(watch("file:/h/.ssh/id_ed25519", true)); got != "never" {
		t.Errorf("a file that is never shown: %q", got)
	}
	if got := detail(watch("file:/h/gone.txt", true)); got != "" {
		t.Errorf("another refusal: %q", got)
	}
	if got := detail(watch("file:/h/.npmrc", false)); got != "not" {
		t.Errorf("a file not shown, for a thread: %q", got)
	}
	if want := []string{"t-1", "t-1", "t-1", ""}; !slices.Equal(tabs, want) {
		t.Errorf("the tabs: %q, want %q", tabs, want)
	}
}

// A watch that its instance refuses when it goes on to it again (plugin.SurfaceUpdate.Err) ends with
// that refusal: for a file no longer shown in its tab with FileNotShown, so that the window draws
// its Show button without opening the view again.
func TestAViewEndsWithItsRefusal(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	c := surfaceViews(t, h)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	stream, err := c.Open(ctx, openView(helloRef))
	if err != nil {
		t.Fatal(err)
	}
	for surfaces.Watches() == 0 {
		time.Sleep(5 * time.Millisecond)
	}
	surfaces.Push(plugin.SurfaceUpdate{Err: plugin.ErrNotShown})
	for stream.Receive() {
	}
	var ce *connect.Error
	if !errors.As(stream.Err(), &ce) || ce.Code() != connect.CodeFailedPrecondition || !slices.ContainsFunc(ce.Details(), func(d *connect.ErrorDetail) bool {
		v, err := d.Value()
		_, is := v.(*v1.FileNotShown)
		return err == nil && is
	}) {
		t.Fatalf("the stream ended with %v", stream.Err())
	}
}

// A plugin page's read is Invoke's with its page, and its read ahead PrefetchResource's, each as
// the call that the mount checks (FrontendCall): only the read ahead is Prefetch, and both are
// the window's, with its tab. Its act is TestAPluginPageActs's.
func TestAPluginPageReads(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	const key = "demo/main/global"
	var calls []string
	surfaces.Call = func(_ context.Context, r plugin.FrontendCall) (plugin.FrontendResult, error) {
		if r.Instance != key || r.Binding != "bound" || r.Version != 5 || r.ArgsJSON != `{"limit":1}` {
			return plugin.FrontendResult{}, plugin.ErrFailedPrecondition
		}
		calls = append(calls, fmt.Sprint(r.Command, " read ", r.ReadOnly, " ahead ", r.Prefetch, " window ", r.Window, " tab ", r.Tab, " select ", r.Select))
		var out plugin.FrontendResult
		out.JSON = []byte(`{"threads":[]}`)
		out.Message = "none"
		return out, nil
	}
	page := NewPage(nil, "", nil).WithPlugins(h)
	h.WithPages(page)
	reads, ahead := pageReadsOf(t, page)
	ref := &v1.PageRef{Page: &v1.PageRef_Plugin{Plugin: &v1.PluginPageRef{Instance: key, Binding: "bound", Version: 5, TabId: "t-1"}}}

	got, err := reads.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "thread.list", Page: ref, ArgsJson: `{"limit":1}`, Select: []string{"threads"}}))
	if err != nil || got.Msg.ResultJson != `{"threads":[]}` || got.Msg.Message != "" {
		t.Fatal(got, err)
	}
	if _, err := ahead.PrefetchResource(t.Context(), connect.NewRequest(&v1.PrefetchResourceRequest{Resource: "thread.list", ArgsJson: `{"limit":1}`, Page: ref})); err != nil {
		t.Fatal(err)
	}
	want := []string{
		"thread.list read true ahead false window true tab t-1 select [threads]",
		"thread.list read true ahead true window true tab t-1 select []",
	}
	if !slices.Equal(calls, want) {
		t.Errorf("the calls:\n%s\nwant\n%s", strings.Join(calls, "\n"), strings.Join(want, "\n"))
	}
}

func TestRequestPageBackend(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	surfaces.Backend = func(_ context.Context, binding string, r pluginsdk.SurfaceRequest) (json.RawMessage, error) {
		// The backend hears which thread the page that asks is about, as with an action.
		if binding != "document" || r.Instance != "demo/main/global" || r.Version != 7 || r.Name != "set-count" || string(r.Input) != `{"count":0}` ||
			r.Context.ThreadID != "s-1" || r.Context.ProjectID != "p-1" {
			return nil, plugin.ErrFailedPrecondition
		}
		return json.RawMessage(`{"previous":42}`), nil
	}
	c := pageBridge(t, h)
	req := &v1.PageBackendRequest{
		Page: pluginRef("demo/main/global", "document", 7), Name: "set-count", InputJson: `{"count":0}`,
		Context: &v1.UiContext{ActiveThreadId: "s-1", ActiveProjectId: "p-1"},
	}
	got, err := c.Backend(t.Context(), connect.NewRequest(req))
	if err != nil || got.Msg.DataJson != `{"previous":42}` {
		t.Fatal(got, err)
	}
	req.Page = pluginRef("demo/main/global", "replaced", 7)
	if _, err := c.Backend(t.Context(), connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
}

// The first view that the window gets on Open has what Store would answer for its binding as it
// is sent, and a later one only when its binding changes: the page took them at mount. The CLI's
// views have none, and a read that fails leaves them out, for the page's Store to say why.
func TestAViewHasItsPagesPreferences(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	const key = "hello/main/thread:s-1"
	state, fail := `{"order":[1]}`, false
	surfaces.Preferences = func(instance, id string, _ *string) (string, error) {
		if instance != key || fail {
			return "", plugin.ErrFailedPrecondition
		}
		return id + " " + state, nil
	}
	surfaces.Shared = func(instance, id string, _ *string) (string, error) {
		return `{"wrap":true}`, nil
	}
	surfaces.Available["hello/main"] = true
	bindings := []string{"binding", "binding", "other"}
	views := func(c codefoundryv1connect.PageServiceClient, next func(n int)) []string {
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		before := surfaces.Watches()
		stream, err := c.Open(ctx, openView(helloRef))
		if err != nil {
			t.Fatal(err)
		}
		for surfaces.Watches() == before {
			time.Sleep(5 * time.Millisecond)
		}
		var got []string
		for n, id := range bindings {
			next(n)
			surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: uint64(n + 1), PreferencesID: id, JSON: []byte(`{"key":"runs"}`)}})
			for stream.Receive() {
				if v := stream.Msg().GetPlugin().GetView(); v != nil {
					p := v.GetPreferences()
					got = append(got, fmt.Sprintf("%v %s %s", p != nil, p.GetStateJson(), p.GetSharedJson()))
					break
				}
			}
		}
		return got
	}
	got := views(pageBridge(t, h), func(n int) {
		if n == 2 {
			state = `{"order":[2,1]}`
		}
	})
	if want := []string{`true binding {"order":[1]} {"wrap":true}`, "false  ", `true other {"order":[2,1]} {"wrap":true}`}; !slices.Equal(got, want) {
		t.Errorf("the window's views: %q, want %q", got, want)
	}
	if got := views(surfaceViews(t, h), func(int) {}); !slices.Equal(got, []string{"false  ", "false  ", "false  "}) {
		t.Errorf("the CLI's views: %q", got)
	}
	if got := views(pageBridge(t, h), func(n int) { fail = n == 0 }); !slices.Equal(got, []string{"false  ", "false  ", `true other {"order":[2,1]} {"wrap":true}`}) {
		t.Errorf("after a failed read: %q", got)
	}
}
