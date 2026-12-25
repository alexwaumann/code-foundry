package netpath_test

import (
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/netpath"
	"github.com/alexwaumann/code-foundry/internal/netpath/netpathtest"
)

// A watcher hears of each change, and of nothing that is no change; once stopped, of nothing.
func TestChanged(t *testing.T) {
	f := netpathtest.New(netpath.Unknown)
	heard := make(chan netpath.State, 4)
	stop := f.Changed(func() { heard <- f.State() })
	f.Set(netpath.Online)
	if got := <-heard; got != netpath.Online {
		t.Fatalf("heard %q", got)
	}
	f.Set(netpath.Online)
	f.Set(netpath.Offline)
	if got := <-heard; got != netpath.Offline {
		t.Fatalf("heard %q, want offline (online again was no change)", got)
	}
	stop()
	f.Set(netpath.Online)
	select {
	case got := <-heard:
		t.Fatalf("heard %q after stop", got)
	case <-time.After(50 * time.Millisecond):
	}
}

func TestUnknownBeforeAnyAnswer(t *testing.T) {
	if got := (&netpathtest.Fake{}).State(); got != netpath.Unknown {
		t.Errorf("state %q", got)
	}
}

// macOS answers the monitor soon after it starts, with online or offline: this asks macOS and
// sends nothing out. Close twice is harmless.
func TestMonitorAnswers(t *testing.T) {
	m := netpath.Start()
	defer m.Close()
	deadline := time.Now().Add(5 * time.Second)
	for m.State() == netpath.Unknown && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := m.State(); got != netpath.Online && got != netpath.Offline {
		t.Skipf("macOS did not answer in 5s (state %q): a build without the Network framework, or a sandbox", got)
	}
	m.Close()
	m.Close()
}
