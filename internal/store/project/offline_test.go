package project

import (
	"testing"
	"time"
)

// While the Mac is offline the fetch loop's rounds fetch nothing, neither what is due nor what
// was asked for after a merge; once the network is back what waited is fetched at once, once.
func TestOfflineFetchWaits(t *testing.T) {
	w := newFetchWorld(t, false)
	w.h.store.SetOnline(false)
	w.advance(20 * time.Minute)
	w.h.store.FetchSoon(w.id, 0)
	w.quiet(t, "offline")
	w.h.store.SetOnline(true)
	w.fetched(t, 1)
	w.ended(t)
	w.quiet(t, "after the fetch that waited")
	// Offline and back with no round in between: nothing waited, nothing to catch up.
	w.h.store.SetOnline(false)
	w.h.store.SetOnline(true)
	w.quiet(t, "after a blip")
}
