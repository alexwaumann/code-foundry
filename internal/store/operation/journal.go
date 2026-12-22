package operation

import (
	"crypto/rand"
	"encoding/hex"
	"slices"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// KeepFinished is how many finished ops the snapshot keeps.
const KeepFinished = 20

// KeepLast is in how many directories the snapshot keeps the last finished Git operation.
const KeepLast = 100

// Journal records the operations of every store: it draws their IDs, keeps the running
// and recent ones, and publishes each change. One lock covers all of it, so events are
// in one order across the stores and each agrees with the snapshot at publish time.
type Journal struct {
	bus *bus.Bus
	now func() time.Time
	run string // of the IDs: another one each time the app starts

	mu       sync.Mutex
	seq      uint64
	active   []*Op // queued and running, in queue order
	finished []Op  // newest first, at most KeepFinished
	last     []Op  // newest first, one per directory, at most KeepLast
	snap     atomic.Pointer[Snapshot]
}

// NewJournal returns an empty journal that publishes Event on b. now is the clock; nil
// means time.Now.
func NewJournal(b *bus.Bus, now func() time.Time) *Journal {
	if now == nil {
		now = time.Now
	}
	var run [4]byte
	_, _ = rand.Read(run[:]) // never fails (crypto/rand)
	j := &Journal{bus: b, now: now, run: hex.EncodeToString(run[:])}
	j.snap.Store(&Snapshot{})
	return j
}

// ID is the ID of the nth operation, from 1. A page can keep one for longer than the app runs, so
// the count alone would name another operation after a restart.
func (j *Journal) ID(n uint64) string { return "op-" + j.run + "-" + strconv.FormatUint(n, 10) }

// Snapshot returns the current snapshot. It never returns nil.
func (j *Journal) Snapshot() *Snapshot { return j.snap.Load() }

// add records op as queued. enqueue hands its job to an executor and reports whether the
// job waits behind another one; an error means it was refused, and nothing is recorded.
// It runs under the journal's lock, which the job's start needs, so an op's Queued event
// always precedes its Started.
func (j *Journal) add(op Op, enqueue func(*Op) (waits bool, err error)) error {
	j.mu.Lock()
	defer j.mu.Unlock()
	op.ID, op.State, op.QueuedAt = j.ID(j.seq+1), StateQueued, j.now()
	waits, err := enqueue(&op)
	if err != nil {
		return err
	}
	j.seq++
	j.active = append(j.active, &op)
	if waits {
		j.publishLocked(Queued, op)
	}
	return nil
}

// start records that op runs.
func (j *Journal) start(op *Op) {
	j.mu.Lock()
	defer j.mu.Unlock()
	op.State, op.StartedAt = StateRunning, j.now()
	j.publishLocked(Started, *op)
}

// progress records the transcript of a running op so far. The op is the executor's.
func (j *Journal) progress(op *Op, output string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	op.Output = output
	j.commitLocked(bus.Of(OutputChanged{ID: op.ID}))
}

// outcome is what finish records: how an op ended.
type outcome struct {
	ok                   bool
	summary, output, url string
	branch               string // replaces Op.Branch unless empty
}

// finish records op's outcome and returns the finished op.
func (j *Journal) finish(op *Op, r outcome) Op {
	j.mu.Lock()
	defer j.mu.Unlock()
	op.FinishedAt = j.now()
	op.Duration = op.FinishedAt.Sub(op.StartedAt)
	op.Summary, op.Output, op.URL = r.summary, r.output, r.url
	if r.branch != "" {
		op.Branch = r.branch
	}
	op.State = StateSucceeded
	if !r.ok {
		op.State = StateFailed
	}
	final := *op
	j.active = slices.DeleteFunc(j.active, func(o *Op) bool { return o == op })
	finished, last := j.finished, j.last
	j.finished = append([]Op{final}, j.finished...)
	if len(j.finished) > KeepFinished {
		j.finished = j.finished[:KeepFinished]
	}
	if final.Kind.Git() && final.WorktreePath != "" {
		others := slices.DeleteFunc(slices.Clone(j.last), func(o Op) bool { return o.WorktreePath == final.WorktreePath })
		j.last = append([]Op{final}, others[:min(len(others), KeepLast-1)]...)
	}
	events := []bus.Event{bus.Of(Event{Type: Finished, Op: final})}
	if gone := append(without(finished, j.finished), without(last, j.last)...); len(gone) > 0 {
		events = append(events, bus.Of(Forgotten{Ops: gone}))
	}
	j.commitLocked(events...)
	return final
}

// without are those of ops that left does not have.
func without(ops, left []Op) []Op {
	return slices.DeleteFunc(slices.Clone(ops), func(o Op) bool {
		return slices.ContainsFunc(left, func(l Op) bool { return l.ID == o.ID })
	})
}

// publishLocked rebuilds the snapshot and publishes the event.
func (j *Journal) publishLocked(t EventType, op Op) {
	j.commitLocked(bus.Of(Event{Type: t, Op: op}))
}

func (j *Journal) commitLocked(events ...bus.Event) {
	s := &Snapshot{Ops: make([]Op, 0, len(j.active)+len(j.finished)), Last: j.last}
	for _, o := range j.active {
		s.Ops = append(s.Ops, *o)
	}
	s.Ops = append(s.Ops, j.finished...)
	bus.Commit(j.bus, func() { j.snap.Store(s) }, events...)
}
