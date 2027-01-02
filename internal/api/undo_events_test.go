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
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// undoFixture is an undo store and EventService with its undo source over it.
type undoFixture struct {
	m   *undo.Manager
	do  func(label, principal string) *undo.Undo
	evs codefoundryv1connect.EventServiceClient
}

func newUndoFixture(t *testing.T) undoFixture {
	t.Helper()
	db, b := dbtest.Open(t), bus.New()
	m := undo.New(undo.Options{DB: db, Bus: b})
	// record makes an undo as a store's act does: in the act's transaction, then Made.
	record := func(label, principal string) *undo.Undo {
		t.Helper()
		ctx := undo.WithRecorder(context.Background(), m.Recorder(undo.Plan{Command: "workspace.rename", Principal: principal, Class: undo.Exact, Label: label}))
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
		mux.Handle(r.Path, r.Handler)
	}
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return undoFixture{m: m, do: record, evs: codefoundryv1connect.NewEventServiceClient(srv.Client(), srv.URL)}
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
		for stream.Receive() {
			if m := stream.Msg(); m.GetHeartbeat() == nil {
				var labels []string
				for _, u := range m.GetUndo().GetUndos() {
					labels = append(labels, u.GetLabel())
				}
				return labels
			}
		}
		t.Fatalf("stream ended: %v", stream.Err())
		return nil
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
