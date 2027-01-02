package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// undoFixture is an undo store and EventService with its undo source over it.
type undoFixture struct {
	m   *undo.Manager
	do  func(label, principal string) *undo.Undo
	rec func(undo.Plan) *undo.Undo
	evs codefoundryv1connect.EventServiceClient
}

// newUndoFixture serves the events stream to the window, or to by.
func newUndoFixture(t *testing.T, by ...capability.Caller) undoFixture {
	t.Helper()
	db, b := dbtest.Open(t), bus.New()
	m := undo.New(undo.Options{DB: db, Bus: b})
	// record makes an undo as a store's act does: in the act's transaction, then Made.
	record := func(p undo.Plan) *undo.Undo {
		t.Helper()
		ctx := undo.WithRecorder(context.Background(), m.Recorder(p))
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := undo.Record(ctx, tx, undo.Part{ID: "name", Data: json.RawMessage(`{}`)}); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		u, _ := undo.From(ctx).Made(ctx)
		return u
	}
	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	mux := http.NewServeMux()
	for _, r := range []Route{NewEvents(EventsDeps{Bus: b, Undos: m, Done: done}).Route()} {
		h := r.Handler
		if len(by) > 0 {
			h = http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
				r.Handler.ServeHTTP(w, q.WithContext(capability.WithCaller(q.Context(), by[0])))
			})
		}
		mux.Handle(r.Path, h)
	}
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	do := func(label, principal string) *undo.Undo {
		return record(undo.Plan{Command: "workspace.rename", Principal: principal, Class: undo.Exact, Label: label})
	}
	return undoFixture{m: m, do: do, rec: record, evs: codefoundryv1connect.NewEventServiceClient(srv.Client(), srv.URL)}
}

// The source sends every undo the user may take back, a thread's too, the newest first, on
// connect and again whole per change: one made, and one taken back, which leaves.
func TestUndoEventSource(t *testing.T) {
	f := newUndoFixture(t)
	older := f.do("Renamed “shop” to “market”", undo.User)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stream, err := f.evs.Watch(ctx, connect.NewRequest(&v1.WatchEventsRequest{Sources: []v1.EventSource{v1.EventSource_EVENT_SOURCE_UNDO}}))
	if err != nil {
		t.Fatal(err)
	}
	next := func() []string {
		t.Helper()
		var labels []string
		for _, u := range nextUndos(t, stream) {
			labels = append(labels, u.GetLabel())
		}
		return labels
	}
	if got := next(); !slices.Equal(got, []string{older.Label}) {
		t.Fatalf("snapshot = %q", got)
	}

	newer := f.do("Renamed “alpha” to “Storefront”", undo.ThreadPrincipal("s-1"))
	if got := next(); !slices.Equal(got, []string{newer.Label, older.Label}) {
		t.Fatalf("after one more = %q", got)
	}
	if _, err := f.m.Take(context.Background(), older.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	if got := next(); !slices.Equal(got, []string{newer.Label}) {
		t.Fatalf("after taking one = %q", got)
	}
}

// nextUndos is the undos of the stream's next undo event.
func nextUndos(t *testing.T, stream *connect.ServerStreamForClient[v1.Event]) []*v1.Undo {
	t.Helper()
	for stream.Receive() {
		if m := stream.Msg(); m.GetHeartbeat() == nil {
			return m.GetUndo().GetUndos()
		}
	}
	t.Fatalf("stream ended: %v", stream.Err())
	return nil
}

// slotRules say where a lasting undo's part stands, as a theme's slot would.
type slotRules struct {
	where undo.Where
	why   string
}

func (r *slotRules) Stands(context.Context, undo.Undo, undo.Part) (undo.Where, string) {
	return r.where, r.why
}
func (*slotRules) Finish(context.Context, undo.Undo, undo.Part) {}

// An undo that lasts as long as what it puts back reaches the window with where that stands: once
// the thing moves under it, the next event says moved and why, so that a card offers no Undo then.
func TestUndoEventSaysWhereALastingUndoStands(t *testing.T) {
	f := newUndoFixture(t)
	rules := &slotRules{where: undo.AsLeft}
	f.m.SetRules(rules)
	u := f.rec(undo.Plan{Command: "theme.save", Principal: undo.User, Class: undo.Exact, Label: "Made Lead's the dark theme", For: -1})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stream, err := f.evs.Watch(ctx, connect.NewRequest(&v1.WatchEventsRequest{Sources: []v1.EventSource{v1.EventSource_EVENT_SOURCE_UNDO}}))
	if err != nil {
		t.Fatal(err)
	}
	got := nextUndos(t, stream)
	if len(got) != 1 || got[0].GetId() != u.ID || got[0].GetStands() != "as-left" || got[0].GetWhy() != "" || got[0].GetExpiresAt() != nil {
		t.Fatalf("snapshot = %v, want the undo as left with no expiry", got)
	}

	rules.where, rules.why = undo.Moved, "the dark theme is Tide Pool now"
	f.m.Recheck(context.Background())
	got = nextUndos(t, stream)
	if len(got) != 1 || got[0].GetStands() != "moved" || got[0].GetWhy() != rules.why {
		t.Fatalf("after the slot moved = %v, want moved and why", got)
	}
}

// An undo reaches the window as undo.list has it: its time only where it has one.
func TestUndoToProto(t *testing.T) {
	at := time.Date(2027, 1, 2, 14, 10, 0, 0, time.UTC)
	u := UndoToProto(undo.Undo{ID: "u-1", Command: "workspace.rename", Class: undo.Exact, Action: "Undo", Label: "Renamed", Loses: "", ExpiresAt: at, CreatedAt: at.Add(-10 * time.Minute)})
	if u.GetId() != "u-1" || u.GetClass() != "exact" || u.GetCommand() != "workspace.rename" || !u.GetExpiresAt().AsTime().Equal(at) || u.GetCreatedAt() == nil {
		t.Errorf("proto = %v", u)
	}
	if UndoToProto(undo.Undo{ID: "u-2"}).GetExpiresAt() != nil {
		t.Error("an undo with no time has one")
	}
}

// An agent's stream has only the undos that it may use: its thread's own, and none for an agent of
// no thread; not the user's, a plugin's or another thread's.
func TestUndoEventForAnAgent(t *testing.T) {
	for _, tt := range []struct {
		name string
		by   capability.Caller
		want []string
	}{
		{"a thread", capability.Caller{Agent: true, Thread: "s-1"}, []string{"Renamed “b” to “c”"}},
		{"an agent of no thread", capability.Caller{Agent: true}, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newUndoFixture(t, tt.by)
			f.do("Renamed “a” to “b”", undo.User)
			f.do("Renamed “b” to “c”", undo.ThreadPrincipal("s-1"))
			f.do("Renamed “c” to “d”", undo.ThreadPrincipal("s-2"))
			f.do("Renamed “d” to “e”", undo.PluginPrincipal("tidy"))
			stream, err := f.evs.Watch(t.Context(), connect.NewRequest(&v1.WatchEventsRequest{Sources: []v1.EventSource{v1.EventSource_EVENT_SOURCE_UNDO}}))
			if err != nil {
				t.Fatal(err)
			}
			var got []string
			for _, u := range nextUndos(t, stream) {
				got = append(got, u.GetLabel())
			}
			if !slices.Equal(got, tt.want) {
				t.Errorf("undos = %q, want %q", got, tt.want)
			}
		})
	}
}
