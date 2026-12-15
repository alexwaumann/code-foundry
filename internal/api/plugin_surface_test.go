package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/structpb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pack"
)

func newSurfaceServer(t *testing.T) (*plugintest.Fake, *plugintest.Surfaces, codefoundryv1connect.PluginServiceClient) {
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
	return fake, surfaces, codefoundryv1connect.NewPluginServiceClient(srv.Client(), srv.URL)
}

var helloRef = &v1.SurfaceRef{Plugin: "hello", Surface: "main", Context: &v1.UiContext{ActiveThreadId: "s-1"}}

func TestPluginListSurfaceAvailability(t *testing.T) {
	fake, surfaces, c := newSurfaceServer(t)
	p := helloPlugin()
	p.Enabled = true
	fake.Put(p)
	surfaces.Why = "it shows a thread"
	list, err := c.List(context.Background(), connect.NewRequest(&v1.ListPluginsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	s := list.Msg.GetPlugins()[0].GetSurfaces()[0]
	if s.GetAvailable() || s.GetUnavailableReason() != "it shows a thread" || s.GetShowCommand() != "plugin.hello.show.main" ||
		s.GetKind() != "plugin.hello.main" || s.GetScope() != "thread" {
		t.Errorf("surface %v", s)
	}
	surfaces.Unknown = map[string]bool{"hello/main": true}
	list, _ = c.List(context.Background(), connect.NewRequest(&v1.ListPluginsRequest{}))
	if s := list.Msg.GetPlugins()[0].GetSurfaces()[0]; s.GetAvailable() || !s.GetUnknown() {
		t.Errorf("a clause not known yet: %v", s)
	}
	surfaces.Available["hello/main"] = true
	list, _ = c.List(context.Background(), connect.NewRequest(&v1.ListPluginsRequest{Context: &v1.UiContext{ActiveThreadId: "s-1"}}))
	if s := list.Msg.GetPlugins()[0].GetSurfaces()[0]; !s.GetAvailable() {
		t.Errorf("surface %v", s)
	}
}

func TestWatchSurface(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := c.WatchSurface(ctx, connect.NewRequest(&v1.WatchSurfaceRequest{Ref: helloRef})); err != nil {
		t.Fatal(err)
	}
	surfaces.Available["hello/main"] = true
	stream, err := c.WatchSurface(ctx, connect.NewRequest(&v1.WatchSurfaceRequest{Ref: helloRef}))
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
	surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 3, JSON: []byte(`{"nodes":[]}`)}})
	surfaces.Push(plugin.SurfaceUpdate{Append: &plugin.SurfaceAppend{Instance: key, Version: 3, Key: "log", Text: "x\n"}})
	surfaces.Push(plugin.SurfaceUpdate{Toast: &plugin.SurfaceToast{Instance: key, Level: "error", Text: "boom"}})
	var got []string
	beats := 0
	for (len(got) < 4 || beats == 0) && stream.Receive() {
		m := stream.Msg()
		switch {
		case m.GetState() != nil:
			got = append(got, "state "+m.GetState().GetPhase().String())
		case m.GetView() != nil:
			got = append(got, fmt.Sprintf("view %d %s", m.GetView().GetVersion(), m.GetView().GetViewJson()))
		case m.GetAppend() != nil:
			got = append(got, "append "+m.GetAppend().GetKey()+" "+m.GetAppend().GetText())
		case m.GetToast() != nil:
			got = append(got, "toast "+m.GetToast().GetText())
		case m.GetHeartbeat() != nil:
			beats++
		}
	}
	want := fmt.Sprint([]string{"state SURFACE_PHASE_LIVE", `view 3 {"nodes":[]}`, "append log x\n", "toast boom"})
	if fmt.Sprint(got) != want {
		t.Errorf("got %q\nwant %q", got, want)
	}
}

func TestGetSurfaceAndAct(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	surfaces.Elements = []plugin.SurfaceElement{{Key: "go", Kind: "click", Action: "go", Label: "Go"}}
	key := "hello/main/thread:s-1"
	go func() {
		for surfaces.Watches() == 0 {
			time.Sleep(5 * time.Millisecond)
		}
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseOpening}})
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 1, JSON: []byte(`{"nodes":[{"key":"cached"}]}`)}})
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive}})
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 2, JSON: []byte(`{"nodes":[]}`)}})
	}()
	res, err := c.GetSurface(ctx, connect.NewRequest(&v1.GetSurfaceRequest{Ref: helloRef}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Msg.GetView().GetVersion() != 2 || res.Msg.GetState().GetPhase() != v1.SurfacePhase_SURFACE_PHASE_LIVE ||
		len(res.Msg.GetElements()) != 1 || res.Msg.GetElements()[0].GetKind() != "click" {
		t.Errorf("get %v", res.Msg)
	}

	values, _ := structpb.NewStruct(map[string]any{"name": "Ada", "on": true, "tags": []any{"a"}})
	v := "x"
	act, err := c.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: key, Version: 2, Key: "go", Action: "go", Value: &v, Values: values}))
	if err != nil || act.Msg.GetVersion() != 2 {
		t.Fatalf("act %v %v", act, err)
	}
	got := surfaces.Acts()[0]
	if got.Instance != key || got.Key != "go" || *got.Value != "x" || got.Values["on"] != true || fmt.Sprint(got.Values["tags"]) != "[a]" {
		t.Errorf("act request %+v", got)
	}
	surfaces.ActErr = fmt.Errorf("%w: it broke", plugin.ErrPluginRefused)
	if _, err := c.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: key, Key: "go"})); connect.CodeOf(err) != connect.CodeAborted {
		t.Errorf("plugin error: %v", err)
	}
	surfaces.ActErr = fmt.Errorf("%w: gone", plugin.ErrFailedPrecondition)
	if _, err := c.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: key, Key: "go"})); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("precondition: %v", err)
	}
	// The plugin did not answer in time, or stopped while it had the act.
	surfaces.ActErr = fmt.Errorf("plugin hello did not answer within 10s: %w", context.DeadlineExceeded)
	if _, err := c.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: key, Key: "go"})); connect.CodeOf(err) != connect.CodeDeadlineExceeded {
		t.Errorf("timeout: %v", err)
	}
	surfaces.ActErr = fmt.Errorf("plugin hello stopped while handling the action: %w", plugin.ErrUnavailable)
	if _, err := c.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: key, Key: "go"})); connect.CodeOf(err) != connect.CodeUnavailable {
		t.Errorf("stopped: %v", err)
	}
}

// settle_ms waits for the views after the first until none has come for that long.
func TestGetSurfaceSettles(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	surfaces.Elements = []plugin.SurfaceElement{{Key: "rerun", Kind: "command", Action: "plugin.hello.rerun", Label: "Rerun", Args: map[string]string{"run": "7"}}}
	key := "hello/main/thread:s-1"
	go func() {
		for surfaces.Watches() == 0 {
			time.Sleep(5 * time.Millisecond)
		}
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive}})
		for v := uint64(1); v <= 3; v++ { // "Loading", then two more 100 ms apart
			surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: v, JSON: []byte(`{"nodes":[]}`)}})
			time.Sleep(100 * time.Millisecond)
		}
	}()
	start := time.Now()
	res, err := c.GetSurface(ctx, connect.NewRequest(&v1.GetSurfaceRequest{Ref: helloRef, SettleMs: 400}))
	if err != nil {
		t.Fatal(err)
	}
	if got := res.Msg.GetView().GetVersion(); got != 3 {
		t.Errorf("settled on version %d, want 3", got)
	}
	if d := time.Since(start); d < 600*time.Millisecond {
		t.Errorf("returned after %s: did not wait for quiet", d)
	}
	if els := res.Msg.GetElements(); len(els) != 1 || els[0].GetArgs()["run"] != "7" {
		t.Errorf("elements %v", els)
	}
}

func TestSurfacesUnimplemented(t *testing.T) {
	_, c := newPluginServer(t)
	_, err := c.Act(context.Background(), connect.NewRequest(&v1.SurfaceActRequest{}))
	var ce *connect.Error
	if !errors.As(err, &ce) || ce.Code() != connect.CodeUnimplemented {
		t.Errorf("act without surfaces: %v", err)
	}
}

// A plugin restarting (a dev rebuild) is down while it starts: GetSurface waits through
// that for the new process's view instead of returning the old one's cached view.
func TestGetSurfaceWaitsThroughStarting(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	key := "hello/main/thread:s-1"
	go func() {
		for surfaces.Watches() == 0 {
			time.Sleep(5 * time.Millisecond)
		}
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhasePluginDown, PluginState: plugin.StateStarting}})
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 1, JSON: []byte(`{"nodes":[{"key":"old"}]}`)}})
		time.Sleep(50 * time.Millisecond)
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseOpening, Message: "updating", PluginState: plugin.StateRunning}})
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive, PluginState: plugin.StateRunning}})
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 2, JSON: []byte(`{"nodes":[{"key":"new"}]}`)}})
	}()
	res, err := c.GetSurface(ctx, connect.NewRequest(&v1.GetSurfaceRequest{Ref: helloRef}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Msg.GetView().GetVersion() != 2 || res.Msg.GetState().GetPhase() != v1.SurfacePhase_SURFACE_PHASE_LIVE {
		t.Errorf("got %v, want the new process's view", res.Msg)
	}
}

// A plugin that is down for good (disabled, failed) still answers at once with what is
// cached.
func TestGetSurfaceDownReturnsCached(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	key := "hello/main/thread:s-1"
	go func() {
		for surfaces.Watches() == 0 {
			time.Sleep(5 * time.Millisecond)
		}
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhasePluginDown, PluginState: plugin.StateFailed}})
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 1, JSON: []byte(`{"nodes":[]}`)}})
	}()
	start := time.Now()
	res, err := c.GetSurface(ctx, connect.NewRequest(&v1.GetSurfaceRequest{Ref: helloRef}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Msg.GetView().GetVersion() != 1 || res.Msg.GetState().GetPhase() != v1.SurfacePhase_SURFACE_PHASE_PLUGIN_DOWN || time.Since(start) > 2*time.Second {
		t.Errorf("got %v after %s", res.Msg, time.Since(start))
	}
}

// GetSurface and Act settle a watched dev plugin first; a failed build is the answer.
func TestSurfaceDevSettle(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	surfaces.Available["hello/main"] = true
	surfaces.SettleErr = fmt.Errorf("plugin hello: %w: code-foundry plugin logs hello", plugin.ErrDevBuildFailed)
	_, err := c.GetSurface(ctx, connect.NewRequest(&v1.GetSurfaceRequest{Ref: helloRef}))
	if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "build failed: code-foundry plugin logs hello") {
		t.Errorf("get: %v", err)
	}
	if _, err := c.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{Instance: "hello/main/thread:s-1", Key: "go"})); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("act: %v", err)
	}
	if got := surfaces.Settles(); fmt.Sprint(got) != "[hello hello]" || surfaces.Watches() != 0 || len(surfaces.Acts()) != 0 {
		t.Errorf("settles %v, watches %d, acts %d", got, surfaces.Watches(), len(surfaces.Acts()))
	}
}

func TestExecutablePageStream(t *testing.T) {
	const entry = "ui/board.html"
	v := &plugin.SurfaceView{Instance: "demo/board/global", Version: 7, PreferencesID: "binding",
		PageAssets: &plugin.PageAssets{Entry: entry, Files: map[string]pack.Asset{
			entry: {MIME: "text/html", Data: []byte("board")},
		}}}
	if got := surfaceViewToProto(v); got.PageAssets != nil || got.PreferencesId != "" {
		t.Fatal("attached document or binding to GetSurface")
	}
	got := surfaceUpdateToProto(plugin.SurfaceUpdate{View: v}).GetView()
	if got.Frontend != nil || got.GetPageAssets().GetEntry() != entry ||
		string(got.GetPageAssets().GetFiles()[entry].GetData()) != "board" || got.PreferencesId != "binding" {
		t.Fatalf("wrong executable page stream: %v", got)
	}
}

func TestGetFrontendSnapshot(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	surfaces.Snapshot = func(_ context.Context, instance string, version uint64, binding, source string) ([]json.RawMessage, error) {
		if instance != "demo/board/global" || version != 2 || binding != "mounted" {
			return nil, plugin.ErrFailedPrecondition
		}
		if source == "empty" {
			return nil, nil
		}
		return []json.RawMessage{json.RawMessage(`{"id":1}`), json.RawMessage(`{"id":2}`)}, nil
	}
	get := func(binding, source string) ([]string, error) {
		r, err := c.GetFrontendSnapshot(t.Context(), connect.NewRequest(&v1.GetFrontendSnapshotRequest{
			Instance: "demo/board/global", Version: 2, Binding: binding, Source: source,
		}))
		if err != nil {
			return nil, err
		}
		return r.Msg.EventsJson, nil
	}
	if events, err := get("mounted", "threads"); err != nil || strings.Join(events, ",") != `{"id":1},{"id":2}` {
		t.Fatalf("snapshot: %v, %v", events, err)
	}
	if events, err := get("mounted", "empty"); err != nil || len(events) != 0 {
		t.Fatalf("empty snapshot: %v, %v", events, err)
	}
	if _, err := get("old", "threads"); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("stale binding: %v", err)
	}
}

func TestFrontendViewAndStream(t *testing.T) {
	const key, entry = "demo/main/thread:s-1", "ui/index.html"
	view := &plugin.SurfaceView{Instance: key, Version: 2, PreferencesID: "binding", Frontend: &plugin.FrontendPage{
		PackageSession: "installation",
		Entry:          entry, Files: map[string]pack.Asset{entry: {MIME: "text/html", Data: []byte("hello")}},
		Events: []string{"threads"}, Reads: []string{"thread.get"}, Commands: []string{"thread.rename"}, Context: []byte(`{"threadId":"s-1"}`),
	}}
	if v := surfaceViewToProto(view); v.Frontend != nil || v.PreferencesId != "" {
		t.Fatal("attached page assets or binding to GetSurface")
	}
	streamed := surfaceUpdateToProto(plugin.SurfaceUpdate{View: view}).GetView()
	if streamed.GetPreferencesId() != view.PreferencesID {
		t.Fatal("missing streamed page binding")
	}
	pg := streamed.GetFrontend()
	if strings.Join(pg.GetReads(), ",") != "thread.get" || strings.Join(pg.GetCommands(), ",") != "thread.rename" {
		t.Fatalf("missing frontend grants: %v", pg)
	}
	if pg.GetPackageSession() != "installation" || pg.GetEntry() != entry || string(pg.GetFiles()[entry].GetData()) != "hello" || pg.GetContextJson() != string(view.Frontend.Context) {
		t.Fatalf("page: %v", pg)
	}
	_, surfaces, c := newSurfaceServer(t)
	events := make(chan plugin.FeedEvent, 1)
	done := make(chan struct{})
	surfaces.Frontend = func(ctx context.Context, instance string, version uint64, source string) (<-chan plugin.FeedEvent, error) {
		if instance != key || version != 2 || source != "threads" {
			return nil, plugin.ErrFailedPrecondition
		}
		context.AfterFunc(ctx, func() { close(done) })
		return events, nil
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	stream, err := c.WatchFrontendEvents(ctx, connect.NewRequest(&v1.WatchFrontendEventsRequest{Instance: key, Version: 2, Source: "threads"}))
	if err != nil {
		t.Fatal(err)
	}
	const payload = `{"threadList":{"snapshot":{}}}`
	events <- plugin.FeedEvent{Source: "threads", Event: []byte(payload), Snapshot: true}
	var gotBeat, gotEvent bool
	for (!gotBeat || !gotEvent) && stream.Receive() {
		msg := stream.Msg()
		if msg.Heartbeat != nil {
			gotBeat = true
		} else if msg.Snapshot && msg.EventJson == payload {
			gotEvent = true
		}
	}
	if !gotBeat || !gotEvent {
		t.Fatalf("beat %v event %v: %v", gotBeat, gotEvent, stream.Err())
	}
	cancel()
	stream.Close()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("feed still live after cancellation")
	}
}

func TestPageCredential(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	const secret = "fake-value"
	surfaces.Credential = func(_ context.Context, req plugin.PageCredentialRequest) (plugin.PageCredentialInfo, error) {
		if req.Binding != "live" || req.Instance != "demo/board/global" || req.Key != "api" || req.Value == nil || *req.Value != secret || req.ExpectedUpdatedAtMS != 12 {
			return plugin.PageCredentialInfo{}, plugin.ErrFailedPrecondition
		}
		return plugin.PageCredentialInfo{Plugin: "demo", BackendAccess: true, UpdatedAtMS: 13}, nil
	}
	value := secret
	req := &v1.PageCredentialRequest{Instance: "demo/board/global", Binding: "live", Key: "api", ExpectedUpdatedAtMs: 12, Value: &value}
	got, err := c.PageCredential(t.Context(), connect.NewRequest(req))
	if err != nil {
		t.Fatal(err)
	}
	if got.Msg.Plugin != "demo" || got.Msg.UpdatedAtMs != 13 || !got.Msg.BackendAccess || got.Msg.MaxBytes != plugin.MaxSecretBytes || strings.Contains(got.Msg.String(), secret) {
		t.Fatal("invalid editor metadata")
	}
	req.Binding = "retired"
	if _, err := c.PageCredential(t.Context(), connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
}

func TestPagePreferences(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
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
	state := `{"order":[2,1]}`
	req := &v1.PagePreferencesRequest{Instance: key, PreferencesId: "binding", StateJson: &state}
	if _, err := c.PagePreferences(t.Context(), connect.NewRequest(req)); err != nil {
		t.Fatal(err)
	}
	req.StateJson = nil
	got, err := c.PagePreferences(t.Context(), connect.NewRequest(req))
	if err != nil || got.Msg.StateJson != state || got.Msg.SharedJson != `{"wrap":true}` {
		t.Fatalf("read: %v, %v", got, err)
	}
	// A write changes the one it names.
	patch := `{"wrap":false}`
	req.SharedJson = &patch
	if _, err := c.PagePreferences(t.Context(), connect.NewRequest(req)); err != nil || shared != patch || saved != state {
		t.Fatalf("shared %s, own %s, %v", shared, saved, err)
	}
	req.SharedJson = nil
	req.PreferencesId = "stale"
	if _, err := c.PagePreferences(t.Context(), connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
}

func TestReportPageErrors(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	var got []plugin.PageError
	surfaces.PageErrors = func(instance, binding string, version uint64, errs []plugin.PageError) error {
		if instance != "demo/main/global" || binding != "binding" || version != 7 {
			return plugin.ErrFailedPrecondition
		}
		got = errs
		return nil
	}
	req := &v1.ReportPageErrorsRequest{Instance: "demo/main/global", PreferencesId: "binding", Version: 7,
		Errors: []*v1.PageError{{Message: "boom", Failed: true, Count: 1}, {Message: "later", Count: 3}}}
	if _, err := c.ReportPageErrors(t.Context(), connect.NewRequest(req)); err != nil {
		t.Fatal(err)
	}
	want := []plugin.PageError{{Message: "boom", Failed: true, Count: 1}, {Message: "later", Count: 3}}
	if !slices.Equal(got, want) {
		t.Errorf("the store was told %+v, want %+v", got, want)
	}
	req.Version = 6
	if _, err := c.ReportPageErrors(t.Context(), connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("a stale report: %v", err)
	}
}

func TestCallFrontendConfirmation(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	surfaces.Call = func(_ context.Context, r plugin.FrontendCall) (plugin.FrontendResult, error) {
		if !r.Interactive || r.ReadOnly || r.Command != "pr.close" || r.Binding != "bound" {
			return plugin.FrontendResult{}, plugin.ErrFailedPrecondition
		}
		if r.ConfirmationID == "" && !r.Approved {
			return plugin.FrontendResult{Asked: true, Confirmation: &plugin.FrontendConfirmation{
				ID: "once", Caller: "Board", Question: plugin.Question{Title: "Close", Message: "Close #7?", Label: "Close pull request"},
			}}, nil
		}
		if r.ConfirmationID != "once" || !r.Approved {
			return plugin.FrontendResult{}, fmt.Errorf("%w: the question is no longer open", plugin.ErrFailedPrecondition)
		}
		var out plugin.FrontendResult
		out.Message = "Closed"
		return out, nil
	}
	req := &v1.CallFrontendRequest{Instance: "board", Binding: "bound", Version: 4, Command: "pr.close", Interactive: true}
	prompt, err := c.CallFrontend(t.Context(), connect.NewRequest(req))
	if err != nil {
		t.Fatal(err)
	}
	q := prompt.Msg.Confirmation
	if !prompt.Msg.Asked || q == nil || q.Caller != "Board" || q.Message != "Close #7?" || q.Label != "Close pull request" || q.Id == "" {
		t.Fatal(prompt)
	}
	req.ConfirmationId, req.Approved = q.Id, true
	done, err := c.CallFrontend(t.Context(), connect.NewRequest(req))
	if err != nil || done.Msg.Confirmation != nil || done.Msg.Asked || done.Msg.Message != "Closed" {
		t.Fatal(done, err)
	}
	req.ConfirmationId = "twice"
	if _, err := c.CallFrontend(t.Context(), connect.NewRequest(req)); err == nil || err.Error() != "failed_precondition: the question is no longer open" {
		t.Errorf("a failed action: %v, want the sentence alone", err)
	}
}

func TestCallFrontend(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	const key = "demo/main/global"
	surfaces.Call = func(_ context.Context, r plugin.FrontendCall) (plugin.FrontendResult, error) {
		if r.Instance != key || r.Binding != "bound" || r.Version != 5 || r.Command != "thread.list" || !r.ReadOnly || !r.Prefetch || r.ArgsJSON != `{"limit":1}` {
			return plugin.FrontendResult{}, plugin.ErrFailedPrecondition
		}
		var out plugin.FrontendResult
		out.JSON = []byte(`{"threads":[]}`)
		out.Message = "none"
		return out, nil
	}
	req := &v1.CallFrontendRequest{Instance: key, Binding: "bound", Version: 5, Command: "thread.list", ArgsJson: `{"limit":1}`, ReadOnly: true, Prefetch: true}
	got, err := c.CallFrontend(t.Context(), connect.NewRequest(req))
	if err != nil || got.Msg.DataJson != `{"threads":[]}` || got.Msg.Message != "none" || got.Msg.Asked {
		t.Fatal(got, err)
	}
	req.ReadOnly = false
	if _, err := c.CallFrontend(t.Context(), connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
}

func TestRequestPageBackend(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	surfaces.Backend = func(_ context.Context, binding string, r pluginsdk.PageRequest) (json.RawMessage, error) {
		if binding != "document" || r.Instance != "demo/main/global" || r.Version != 7 || r.Name != "set-count" || string(r.Input) != `{"count":0}` {
			return nil, plugin.ErrFailedPrecondition
		}
		return json.RawMessage(`{"previous":42}`), nil
	}
	req := &v1.RequestPageBackendRequest{
		Instance: "demo/main/global", Binding: "document", Version: 7, Name: "set-count", InputJson: `{"count":0}`,
	}
	got, err := c.RequestPageBackend(t.Context(), connect.NewRequest(req))
	if err != nil || got.Msg.DataJson != `{"previous":42}` {
		t.Fatal(got, err)
	}
	req.Binding = "replaced"
	if _, err := c.RequestPageBackend(t.Context(), connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
}
