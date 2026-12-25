package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/internal/store/update/updatetest"
)

type updateFixture struct {
	store     *update.Store
	source    *updatetest.Source
	installer *updatetest.Installer
	h         *Update
	events    codefoundryv1connect.EventServiceClient
}

func newUpdateFixture(t *testing.T, current string) *updateFixture {
	t.Helper()
	b := bus.New()
	disk := updatetest.NewOnDisk(current)
	f := &updateFixture{source: updatetest.NewSource("v0.2.0"), installer: updatetest.NewInstaller(disk)}
	opts := update.Options{
		Current: current, Repo: "o/n", Source: f.source, Installer: f.installer,
		InstalledVersion: disk.Version, StagedVersion: f.installer.Staged().Version, Bus: b, InitialDelay: time.Hour,
		// The flow drives Download itself; automatic downloads are the store's tests.
		ManualDownload: true,
	}
	if !update.IsSemver(current) {
		opts.DisabledReason = "dev build"
	}
	f.store = update.Start(context.Background(), opts)
	t.Cleanup(f.store.Close)
	f.h = NewUpdate(f.store, b)
	mux := http.NewServeMux()
	r := NewEvents(EventsDeps{Bus: b, Update: f.store}).Route()
	mux.Handle(r.Path, r.Handler)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	f.events = codefoundryv1connect.NewEventServiceClient(srv.Client(), srv.URL)
	return f
}

// watchUpdates follows the updater's events, as the window's host does.
func (f *updateFixture) watchUpdates(ctx context.Context, t *testing.T) func() *v1.UpdateEvent {
	t.Helper()
	w, err := f.events.Watch(ctx, connect.NewRequest(&v1.WatchEventsRequest{Sources: []v1.EventSource{v1.EventSource_EVENT_SOURCE_UPDATE}}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return func() *v1.UpdateEvent {
		t.Helper()
		for w.Receive() {
			if ev := w.Msg().GetUpdate(); ev != nil {
				return ev
			}
		}
		t.Fatalf("watch ended: %v", w.Err())
		return nil
	}
}

func TestUpdateFlow(t *testing.T) {
	f := newUpdateFixture(t, "v0.1.0")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	next := f.watchUpdates(ctx, t)
	if st := next().GetStatus(); st.GetState() != v1.UpdateState_UPDATE_STATE_IDLE || !st.GetEnabled() || st.GetCurrentVersion() != "v0.1.0" || st.GetReleaseRepo() != "o/n" || st.GetChannel() != "stable" {
		t.Fatalf("snapshot %v", st)
	}

	// Before a download: nothing to install. (Download checks first, so it is not refused
	// before a check; the store tests cover it.)
	if _, err := f.h.Install(ctx); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("Install err = %v", err)
	}

	st, err := f.h.Check(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if st.GetState() != v1.UpdateState_UPDATE_STATE_AVAILABLE || st.GetTargetVersion() != "v0.2.0" || st.GetNotesUrl() == "" || st.GetLastCheckedAt() == nil {
		t.Fatalf("check %v", st)
	}
	// Watch saw checking, then available.
	if !next().GetStatus().GetChecking() {
		t.Fatal("no checking event")
	}
	if next().GetStatus().GetState() != v1.UpdateState_UPDATE_STATE_AVAILABLE {
		t.Fatal("no available event")
	}

	// Available, not downloaded: Install is refused.
	if _, err := f.h.Install(ctx); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("Install before Download err = %v", err)
	}
	dr, err := f.h.Download(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if dr.GetState() != v1.UpdateState_UPDATE_STATE_DOWNLOADING {
		t.Fatalf("download %v", dr)
	}
	for {
		if s := next().GetStatus(); s.GetState() == v1.UpdateState_UPDATE_STATE_DOWNLOADED {
			if s.GetTargetVersion() != "v0.2.0" {
				t.Fatalf("downloaded %v", s)
			}
			break
		}
	}

	ir, err := f.h.Install(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if ir.GetState() != v1.UpdateState_UPDATE_STATE_INSTALLED {
		t.Fatalf("install %v", ir)
	}
	if next().GetStatus().GetState() != v1.UpdateState_UPDATE_STATE_INSTALLED {
		t.Fatal("no installed event")
	}

	rr, err := f.h.Relaunch(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rr != 1 { // the events stream
		t.Fatalf("delivered %d", rr)
	}
	sawRestart, sawRelaunch := false, false
	for !sawRestart || !sawRelaunch {
		ev := next()
		sawRelaunch = sawRelaunch || ev.GetRelaunchRequested() != nil
		sawRestart = sawRestart || ev.GetStatus().GetState() == v1.UpdateState_UPDATE_STATE_RESTART_REQUIRED
	}
}

// TestUpdateRequestRestart: RequestRestart reaches the EventService streams as
// restart_requested and leaves the status alone.
func TestUpdateRequestRestart(t *testing.T) {
	f := newUpdateFixture(t, "v0.1.0")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	e, err := f.events.Watch(ctx, connect.NewRequest(&v1.WatchEventsRequest{Sources: []v1.EventSource{v1.EventSource_EVENT_SOURCE_UPDATE}}))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = e.Close() }()
	// The snapshot arrives after the stream subscribed.
	if !e.Receive() || e.Msg().GetUpdate().GetStatus() == nil {
		t.Fatalf("events snapshot %v (%v)", e.Msg(), e.Err())
	}

	rr, err := f.h.RequestRestart(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rr != 1 { // the events stream
		t.Fatalf("delivered %d, want 1", rr)
	}
	if !e.Receive() || e.Msg().GetUpdate().GetRestartRequested() == nil {
		t.Fatalf("events: want restart_requested, got %v (%v)", e.Msg(), e.Err())
	}
	if st := f.store.Snapshot(); st.State != update.Idle {
		t.Fatalf("state %v after RequestRestart, want idle", st.State)
	}
}

func TestUpdateCheckErrorIsUnavailable(t *testing.T) {
	f := newUpdateFixture(t, "v0.1.0")
	f.source.Set("", errors.New("gh: error connecting to api.github.com"))
	_, err := f.h.Check(context.Background())
	if connect.CodeOf(err) != connect.CodeUnavailable {
		t.Fatalf("err = %v", err)
	}
	if f.h.Status().GetLastCheckError() == "" {
		t.Fatal("last_check_error not set")
	}
}
