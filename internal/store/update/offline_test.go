package update_test

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/update"
)

// TestOfflineScheduledCheckWaits: while the Mac is offline the scheduled check does not ask,
// records no error and no check, and runs at once when the network is back.
func TestOfflineScheduledCheckWaits(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newRig(t, "v0.2.0", func(o *update.Options) { o.InitialDelay, o.Tick = time.Minute, time.Minute })
		r.store.SetOnline(false)
		time.Sleep(3 * time.Hour)
		synctest.Wait()
		if n := r.source.Calls(); n != 0 {
			t.Fatalf("asked %d times while offline", n)
		}
		if st := r.store.Snapshot(); st.State != update.Idle || !st.LastCheckedAt.IsZero() || st.LastCheckError != "" {
			t.Fatalf("status changed while offline: %+v", st)
		}
		r.store.SetOnline(true)
		synctest.Wait()
		if n := r.source.Calls(); n != 1 {
			t.Fatalf("asked %d times once back, want 1 at once", n)
		}
		if st := r.store.Snapshot(); st.State != update.Available || st.Target != "v0.2.0" {
			t.Fatalf("after the check %+v", st)
		}
		// Back online with nothing missed: no extra check.
		r.store.SetOnline(false)
		r.store.SetOnline(true)
		synctest.Wait()
		if n := r.source.Calls(); n != 1 {
			t.Fatalf("asked %d times after a blip with nothing missed", n)
		}
	})
}

// TestOfflineFailedScheduledCheckIsNoFailure: the network goes while a scheduled check asks:
// its failure records no error, and it asks again once the network is back.
func TestOfflineFailedScheduledCheckIsNoFailure(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newRig(t, "v0.2.0", func(o *update.Options) { o.InitialDelay, o.Tick = time.Minute, time.Minute })
		r.source.Block()
		time.Sleep(time.Minute)
		synctest.Wait()
		r.store.SetOnline(false)
		r.source.Set("", errors.New("dial tcp: no route to host"))
		r.source.Unblock()
		synctest.Wait()
		if st := r.store.Snapshot(); st.LastCheckError != "" || !st.LastCheckedAt.IsZero() {
			t.Fatalf("a check that failed offline was recorded: %+v", st)
		}
		r.source.Set("v0.2.0", nil)
		r.store.SetOnline(true)
		synctest.Wait()
		if n := r.source.Calls(); n != 2 {
			t.Fatalf("asked %d times, want once more when back", n)
		}
		if st := r.store.Snapshot(); st.State != update.Available || st.LastCheckError != "" {
			t.Fatalf("after the network came back %+v", st)
		}
	})
}

// TestOfflineAskedCheckIsTried: what the user asks for is tried whatever the state says (a
// VPN or a local proxy may work), and its failure is reported as usual.
func TestOfflineAskedCheckIsTried(t *testing.T) {
	r := newRig(t, "v0.2.0", nil)
	r.store.SetOnline(false)
	if st, err := r.store.Check(context.Background()); err != nil || st.State != update.Available {
		t.Fatalf("Check offline: %+v, %v", st, err)
	}
	r.source.Set("", errors.New("dial tcp: no route to host"))
	st, err := r.store.Check(context.Background())
	if err == nil || st.LastCheckError == "" {
		t.Fatalf("an asked check's failure offline: %+v, %v; want it reported", st, err)
	}
}

// TestOfflineAutomaticDownloadIsNoFailure: an automatic download that fails while the Mac is
// offline counts no attempt and shows no reason; it downloads again once the network is back.
func TestOfflineAutomaticDownloadIsNoFailure(t *testing.T) {
	r := newAutoRig(t, "v0.2.0")
	release := r.installer.HoldTag("v0.2.0")
	r.installer.FailTag("v0.2.0", errors.New("installer: exit status 1: could not resolve host"))
	if _, err := r.store.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	r.waitDownloads(t, 1)
	calls := r.source.Calls()
	r.store.SetOnline(false)
	release()
	st := r.waitTarget(t, update.Available, "v0.2.0")
	if st.FailureReason != "" {
		t.Fatalf("a download that failed offline shows %q", st.FailureReason)
	}
	if n := r.source.Calls(); n != calls {
		t.Fatalf("checked again offline: %d calls, want %d", n, calls)
	}
	r.installer.FailTag("v0.2.0", nil)
	r.store.SetOnline(true)
	r.waitTarget(t, update.Downloaded, "v0.2.0")
	if got := r.installer.Calls(); len(got) != 2 {
		t.Fatalf("downloads %v, want the one again once back", got)
	}
}
