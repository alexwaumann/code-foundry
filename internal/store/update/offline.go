package update

// While the Mac is offline (internal/netpath, which the daemon passes on with SetOnline) what
// goes on by itself waits for the network: the scheduled check, and the downloads it starts.
// It makes no error and no notice, keeps what the status says, and counts no failure. Once the
// network is back, what waited runs at once. What the user asks for (Check, Download) is always
// tried: a VPN or a local proxy may work all the same.

// SetOnline records whether the Mac is online. Until it is called the store takes it to be
// online, as it does a state that macOS has not given yet.
func (s *Store) SetOnline(online bool) {
	s.mu.Lock()
	s.offline = !online
	again := online && s.missed
	if online {
		s.missed = false
	}
	s.mu.Unlock()
	if again {
		select {
		case s.recheck <- struct{}{}:
		default: // a check is already queued
		}
	}
}

// waitForNetwork reports whether the scheduled check waits for the network, and notes that
// it did, so that it runs once the network is back.
func (s *Store) waitForNetwork() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.offline {
		s.missed = true
	}
	return s.offline
}
