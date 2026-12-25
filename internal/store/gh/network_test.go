package gh

import (
	"testing"
	"time"
)

// The Mac online again: the store drops its idle connections, clears the pause that failed
// requests set while it was offline, and polls at once instead of waiting out the backoff.
func TestNetworkUpRecovers(t *testing.T) {
	g := newFakeGitHub()
	g.setRepo("o/r", &fakeRepo{branch: "main", sha: "s1"})
	f := &dropperFakeRunner{fakeRunner: (&fakeRunner{}).serve(g)}
	opts := testOptions(openTestDB(t), f, nil)
	opts.PollInterval = 5 * time.Minute
	opts.NetworkBackoff = DefaultNetworkBackoff
	opts.MaxBackoff = DefaultMaxBackoff
	opts.Presence = func() Presence { return PresenceForeground }
	s := startStore(t, opts)
	waitFor(t, "initial poll", func() bool { return f.count("Poll") == 1 })

	// Offline: polls failed and backed off.
	s.mu.Lock()
	s.pauseUntil = s.opts.Now().Add(10 * time.Minute)
	s.pauseErr = ErrNetwork
	s.globalFailures = 5
	s.mu.Unlock()

	s.NetworkUp()
	waitFor(t, "a poll at once", func() bool { return f.count("Poll") >= 2 })
	if drops := f.drops.Load(); drops != 1 {
		t.Errorf("CloseIdleConnections calls = %d, want 1", drops)
	}
	s.mu.Lock()
	paused, failures := s.pausedLocked(), s.globalFailures
	s.mu.Unlock()
	if paused != nil || failures != 0 {
		t.Errorf("pause %v, failures %d: want none", paused, failures)
	}
}
