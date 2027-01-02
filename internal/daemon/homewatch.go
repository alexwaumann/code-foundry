package daemon

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"syscall"
	"time"
)

// homeLookEvery is how often a running daemon looks whether its home is still the folder it
// started in. A daemon a CLI command started has no other end: with a scratch home deleted
// under it, it and its children would run on until somebody kills them. A stat is cheap;
// an fsevents watch would cost more than it is worth for this.
const homeLookEvery = 30 * time.Second

// clockSlack is how far the wall clock may move apart from the monotonic one between two
// looks that still follow each other. If they move further apart, the Mac slept (the monotonic
// clock stops) or the clock was changed.
const clockSlack = 2 * time.Second

// errHomeGone is the shutdown cause of a daemon whose home is gone, or is another folder now.
var errHomeGone = errors.New("the daemon's home is gone")

// fileID tells one file from another at the same path.
type fileID struct{ dev, ino uint64 }

func idOf(fi fs.FileInfo) fileID {
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return fileID{}
	}
	return fileID{dev: uint64(st.Dev), ino: st.Ino}
}

func statID(path string) (fileID, error) {
	fi, err := os.Stat(path)
	if err != nil {
		return fileID{}, err
	}
	return idOf(fi), nil
}

// watched is a path and the file that was at it when the daemon started.
type watched struct {
	name, path string
	id         fileID
}

// homeState is what one look found.
type homeState int

const (
	homeHere    homeState = iota // the home and the lock are the ones the daemon started with
	homeLost                     // one of them does not exist, or another is at its path
	homeUnknown                  // a stat failed another way: no permission, I/O, a volume that is slow
)

// homeWatch decides from looks taken now and then whether the daemon's home is lost. Only
// two lost looks in a row end the daemon, and nothing else does: an error of another kind
// is no answer.
type homeWatch struct {
	every      time.Duration
	stat       func(path string) (fileID, error)
	home, lock watched

	lost int     // lost looks in a row
	prev instant // when the last of them was taken
}

// instant is when a look was taken, on both clocks.
type instant struct {
	mono time.Duration // the monotonic clock: stops while the Mac sleeps, and no change of the clock moves it
	wall time.Time     // the wall clock: runs on through a sleep, and moves with the clock
}

// newHomeWatch notes the home, and the lock file held open in it, as they are now. every 0
// is homeLookEvery.
func newHomeWatch(home string, lock *os.File, every time.Duration) (*homeWatch, error) {
	h, err := statID(home)
	if err != nil {
		return nil, fmt.Errorf("daemon: %w", err)
	}
	l, err := lock.Stat()
	if err != nil {
		return nil, fmt.Errorf("daemon: stat lock: %w", err)
	}
	if every <= 0 {
		every = homeLookEvery
	}
	return &homeWatch{
		every: every, stat: statID,
		home: watched{name: "folder", path: home, id: h},
		lock: watched{name: "lock file", path: lock.Name(), id: idOf(l)},
	}, nil
}

// check looks once. The lock file is in the home, so it is looked at only while the home is here.
// Safe beside look: it reads only what never changes.
func (w *homeWatch) check() (homeState, string) {
	for _, f := range []watched{w.home, w.lock} {
		id, err := w.stat(f.path)
		switch {
		case errors.Is(err, fs.ErrNotExist):
			return homeLost, fmt.Sprintf("the %s %s does not exist", f.name, f.path)
		case err != nil:
			return homeUnknown, ""
		case id != f.id:
			return homeLost, fmt.Sprintf("another %s is at %s", f.name, f.path)
		}
	}
	return homeHere, ""
}

// look checks at at, and reports whether that was the second lost look in a row, and why.
func (w *homeWatch) look(at instant) (gone bool, why string) {
	state, why := w.check()
	if state != homeLost {
		w.lost = 0
		return false, ""
	}
	if w.lost > 0 && w.follows(at) {
		w.lost++
	} else {
		w.lost = 1
	}
	w.prev = at
	return w.lost >= 2, why
}

// follows reports whether a look at at comes right after the one at w.prev: both clocks agree
// on how long it was, and no look was missed, give or take a busy machine's slack. Across a
// sleep the monotonic clock stops and the wall clock does not; a change of the clock moves only
// the wall clock. Then the next look has to find the home lost again.
func (w *homeWatch) follows(at instant) bool {
	mono := at.mono - w.prev.mono
	wall := at.wall.Sub(w.prev.wall)
	return mono > 0 && mono <= 2*w.every+clockSlack && (wall-mono).Abs() <= clockSlack
}

// watchHome looks every w.every until ctx ends, and calls gone once the home is lost.
func watchHome(ctx context.Context, w *homeWatch, gone func(cause error)) {
	start := time.Now()
	t := time.NewTimer(w.every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		now := time.Now()
		if lost, why := w.look(instant{mono: now.Sub(start), wall: now.Round(0)}); lost {
			gone(fmt.Errorf("%w: %s", errHomeGone, why))
			return
		}
		t.Reset(w.every) // after the look: a stat that hangs does not pile up looks
	}
}
