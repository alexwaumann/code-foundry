package pageop

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// The last comparison of a checkout, for a read that comes when nothing has changed: most
// often the page's, right after the read ahead of the press that opened it, while the status
// that the read ahead's follow started has told everyone that the checkout may have changed.
// The checkout's revision does not move for a file that its last status found unchanged until
// the next status, so the file watcher's mark from before the comparison has to be the same
// too (project.CheckoutReader.TreeMark).

const (
	// sameAfter is how long a comparison that no feed follows is kept: a read ahead's, until
	// the read of the page that it was for.
	sameAfter = 5 * time.Second
	// sameFilesMax: a longer list is compared again. Its memory is the daemon's for as long as
	// the page is open, and a comparison of so many files is seldom read again unchanged.
	sameFilesMax = comparePageFiles
)

// compareKey names a comparison of a, whichever page of it is asked for: what is kept of it is
// kept by it.
func compareKey(a compareArgs) (string, error) {
	a.After = ""
	b, err := json.Marshal(a)
	return string(b), err
}

// compared is what the store answered, at the revision and with the mark from before it read.
type compared struct {
	rev     string
	mark    uint64
	watched bool // the mark says something
	c       project.WorktreeCompare
}

// sameCompares keeps the last comparison of each checkout and arguments, while a feed follows
// it and for sameAfter after.
type sameCompares struct {
	mu sync.Mutex
	by map[string]*sameCompare
}

type sameCompare struct {
	holds int      // the feeds that follow it
	gen   int      // the last drop that was planned; an earlier one does nothing
	last  compared // has a value if last.watched
}

// entry is the one of key, made if there is none. The caller holds s.mu.
func (s *sameCompares) entry(key string) *sameCompare {
	e := s.by[key]
	if e == nil {
		if s.by == nil {
			s.by = map[string]*sameCompare{}
		}
		e = &sameCompare{}
		s.by[key] = e
	}
	return e
}

// dropLater drops e in sameAfter unless a feed follows it by then. The caller holds s.mu.
func (s *sameCompares) dropLater(key string, e *sameCompare) {
	e.gen++
	gen := e.gen
	time.AfterFunc(sameAfter, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.by[key] == e && e.holds == 0 && e.gen == gen {
			delete(s.by, key)
		}
	})
}

// hold keeps the comparison of key until release.
func (s *sameCompares) hold(key string) (release func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e := s.entry(key)
	e.holds++
	return sync.OnceFunc(func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if e.holds--; e.holds == 0 {
			s.dropLater(key, e)
		}
	})
}

// held is no change: while a feed follows the comparison of key, it is kept.
func (s *sameCompares) held(key string) plugin.Change {
	return plugin.From(func(ctx context.Context, _ func()) error {
		context.AfterFunc(ctx, s.hold(key))
		return nil
	})
}

// put keeps c as key's last comparison, if a later one can tell that it is still the same.
func (s *sameCompares) put(key string, c compared) {
	if !c.watched || len(c.c.Files) > sameFilesMax {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	e := s.entry(key)
	e.last = c
	if e.holds == 0 {
		s.dropLater(key, e)
	}
}

// get is key's last comparison if the checkout is as it was when it began: the same revision
// rev, and the same mark, of a watcher that covers it now.
func (s *sameCompares) get(key, rev string, mark uint64, watched bool) (compared, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e := s.by[key]
	if e == nil || !watched || !e.last.watched || e.last.rev != rev || e.last.mark != mark {
		return compared{}, false
	}
	return e.last, true
}
