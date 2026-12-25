package project

// While the Mac is offline (internal/netpath, which the daemon passes on with SetOnline) the
// fetch loop waits for the network: the projects' scheduled fetches, a fetch asked for after a
// merge (FetchSoon) and the auto pull that follows a fetch. It makes no error and no notice,
// and what was due is fetched at once when the network is back. What the user asks for (a
// thread's base, a pull, a push) is always tried, since a VPN or a local proxy may work all
// the same.

// SetOnline records whether the Mac is online. Until it is called the store takes it to be
// online, as it does a state that macOS has not given yet.
func (g *Git) SetOnline(online bool) {
	g.net.Lock()
	g.net.offline = !online
	again := online && g.net.missed
	if online {
		g.net.missed = false
	}
	g.net.Unlock()
	if again {
		select {
		case g.fetchWake <- struct{}{}:
		default: // a round is already on its way
		}
	}
}

// fetchWaits is the fetch loop's waits: true while offline, and it notes that a round waited,
// so that SetOnline starts one.
func (g *Git) fetchWaits() bool {
	g.net.Lock()
	defer g.net.Unlock()
	if g.net.offline {
		g.net.missed = true
	}
	return g.net.offline
}
