// Package operationtest holds what the fakes of the stores that run operations share
// (gitopstest, desktoptest).
package operationtest

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

// NewJournal returns a journal publishing on b whose clock moves one second each time it
// is read, so an operation run alone takes a second.
func NewJournal(b *bus.Bus) *operation.Journal {
	now := time.Unix(1_700_000_000, 0) // read under the journal's lock
	return operation.NewJournal(b, func() time.Time {
		now = now.Add(time.Second)
		return now
	})
}

// Fake is the part of a fake store that runs its operations: each finishes at once, is
// recorded in the journal as the real store's are, and succeeds with summary "<kind> ok"
// unless Fail is set.
type Fake struct {
	exec *operation.Executor

	mu sync.Mutex
	// Err, when set, is returned by every operation method (a bad request).
	Err error
	// Fail, when set, makes every op finish FAILED with this summary.
	Fail string
	// URL is set on every op's URL.
	URL string
	// Calls records calls, e.g. "Push /w force=true".
	Calls []string
}

// New returns a Fake recording in j.
func New(j *operation.Journal) *Fake {
	timeouts := map[operation.Kind]time.Duration{}
	for k := operation.KindFetch; k <= operation.KindOpenURL; k++ {
		timeouts[k] = time.Minute
	}
	return &Fake{exec: operation.NewExecutor(operation.ExecutorOptions{Journal: j, Timeouts: timeouts})}
}

// Record adds call to Calls.
func (f *Fake) Record(call string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Calls = append(f.Calls, call)
}

// Do records call and runs an operation of kind in path.
func (f *Fake) Do(kind operation.Kind, path, call string) (operation.Op, error) {
	f.Record(call)
	f.mu.Lock()
	err, fail, url := f.Err, f.Fail, f.URL
	f.mu.Unlock()
	if err != nil {
		return operation.Op{}, err
	}
	return f.exec.Submit(context.Background(), operation.Request{
		Op: operation.Op{Kind: kind, Title: kind.String() + " " + path, WorktreePath: path},
		Body: func(_ context.Context, r *operation.Run) (string, string, error) {
			r.Note("$ %s", call)
			if fail != "" {
				return "", url, errors.New(fail)
			}
			return kind.String() + " ok", url, nil
		},
	})
}
