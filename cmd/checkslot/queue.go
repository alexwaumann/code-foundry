package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

// queue is the slots and the line of checks waiting for one.
type queue struct {
	lock  string        // the first slot's file
	slots int           // how many there are
	poll  time.Duration // how often a waiting check looks again
}

// wait is what a check is told when it has to wait.
type wait struct {
	running int // slots held
	ahead   int // checks that came first and wait still
}

func (q queue) slot(i int) string {
	if i == 0 {
		return q.lock
	}
	return fmt.Sprintf("%s.%d", q.lock, i+1)
}

func (q queue) dir() string { return q.lock + ".queue" }

// number is which slot f, as acquire returned it, is, counted from 1.
func (q queue) number(f *os.File) int {
	for i := range q.slots {
		if f.Name() == q.slot(i) {
			return i + 1
		}
	}
	return 0
}

// acquire waits until no live check came before this one and a slot is free, takes the
// slot and returns its file, which holds the lock until it is closed. waiting is called once,
// the first time the check has to wait for a slot.
func (q queue) acquire(ctx context.Context, waiting func(wait)) (*os.File, error) {
	if err := os.MkdirAll(q.dir(), 0o755); err != nil {
		return nil, err
	}
	ticket, name, err := q.enqueue()
	if err != nil {
		return nil, err
	}
	defer func() {
		_ = os.Remove(filepath.Join(q.dir(), name))
		_ = ticket.Close()
	}()
	told := false
	for {
		ahead, err := q.ahead(name)
		if err != nil {
			return nil, err
		}
		if ahead == 0 {
			if f := q.take(); f != nil {
				return f, nil
			}
		}
		// A check behind others that start at the same moment waits a poll for nothing: it is
		// told only when every slot is taken.
		if !told {
			if w := (wait{running: q.running(), ahead: ahead}); w.running >= q.slots {
				told = true
				waiting(w)
			}
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(q.poll):
		}
	}
}

var tickets atomic.Int64

// enqueue writes this check's ticket, locked before it has its name so that no one takes it
// for a dead check's, and returns it with its name. Names sort by when their checks came. The
// file is locked as it is made (O_EXLOCK): made first and locked after, another check could
// find it unlocked in between, take it for a dead check's and remove it.
func (q queue) enqueue() (*os.File, string, error) {
	n := tickets.Add(1)
	tmp := filepath.Join(q.dir(), fmt.Sprintf(".new-%d-%d", os.Getpid(), n))
	f, err := os.OpenFile(tmp, os.O_RDWR|os.O_CREATE|os.O_EXCL|syscall.O_EXLOCK, 0o644)
	if err != nil {
		return nil, "", err
	}
	name := fmt.Sprintf("%020d-%d-%d", time.Now().UnixNano(), os.Getpid(), n)
	err = os.Rename(tmp, filepath.Join(q.dir(), name))
	if err != nil {
		_ = os.Remove(f.Name())
		_ = f.Close()
		return nil, "", err
	}
	return f, name, nil
}

// ahead counts the live tickets older than name, and removes those of dead checks.
func (q queue) ahead(name string) (int, error) {
	entries, err := os.ReadDir(q.dir())
	if err != nil {
		return 0, err
	}
	n := 0
	for _, e := range entries {
		other := e.Name()
		if other == name {
			continue
		}
		if !held(filepath.Join(q.dir(), other), true) {
			continue
		}
		if !strings.HasPrefix(other, ".") && other < name {
			n++
		}
	}
	return n, nil
}

// take locks the first free slot, or returns nil when all are held.
func (q queue) take() *os.File {
	for i := range q.slots {
		f, err := os.OpenFile(q.slot(i), os.O_RDWR|os.O_CREATE, 0o644)
		if err != nil {
			continue
		}
		if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err == nil {
			return f
		}
		_ = f.Close()
	}
	return nil
}

// running counts the slots that are held.
func (q queue) running() int {
	n := 0
	for i := range q.slots {
		if held(q.slot(i), false) {
			n++
		}
	}
	return n
}

// held says whether someone holds path's lock. A file no one holds is removed when remove is
// set (a ticket of a check that died); one that is not there is not held.
func held(path string, remove bool) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if errors.Is(err, syscall.EWOULDBLOCK) {
		return true
	}
	if err == nil && remove {
		_ = os.Remove(path)
	}
	return false
}
