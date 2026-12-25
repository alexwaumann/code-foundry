package gh

// While the Mac is offline (internal/netpath, which the daemon passes on with SetOnline) what
// goes on by itself waits for the network: the poll, the fast poll of open pull requests, the
// auth check, the background jobs and the connection warm-up. It makes no error and no notice,
// keeps what the snapshot says, and counts no failure for the backoff. What someone waits for
// is always tried, since a VPN or a local proxy may work all the same; its failure is the
// caller's, and sets no pause. Once the network is back the store recovers as after a wake
// (NetworkUp) and what waited runs.

// SetOnline records whether the Mac is online. Until it is called the store takes it to be
// online, as it does a state that macOS has not given yet.
func (s *Store) SetOnline(online bool) {
	s.mu.Lock()
	was := s.offline
	s.offline = !online
	s.mu.Unlock()
	if online && was {
		s.NetworkUp()
	}
	// The worker waits for a nudge, not a timer, while offline.
	s.nudge()
}

func (s *Store) isOffline() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.offline
}
