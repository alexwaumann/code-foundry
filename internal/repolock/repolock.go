// Package repolock makes the app's own Git commands take turns on the two parts of a
// repository that Git does not make them take turns on.
//
// Linked worktrees have an index, a HEAD and files each, and share the rest, which is in
// the common Git directory. Most of what is shared needs nothing from us: objects are
// added under new names, every ref has its own lock file, and a command waits for
// packed-refs.lock (1 s). Two parts are different:
//
//   - The remote-tracking refs (RemoteRefs, RemoteRef). A fetch reads the refs it may
//     move, then downloads, then moves each only if it still is what was read. It holds
//     no lock meanwhile; a second fetch that finishes first makes it fail ("incorrect old
//     value provided"). So the fetches of one ref take turns, downloads included.
//   - .git/config (Config). Git does not wait for config.lock: it fails, or goes on and
//     leaves a branch without its upstream. Writing it takes milliseconds.
//
// Everything else runs at the same time as both. A slow fetch holds up no commit, no
// worktree being added or removed and no branch being deleted. Nor need a fetch of one
// branch wait that has no ref here yet: git expects no old value of it.
//
// Work nobody waits for gives way to work somebody does (DoBackground). A fetch on a timer
// that hangs would otherwise hold up a user's for as long as it may run.
//
// # Order
//
// A Git command that changes a checkout waits for the checkout first (gitops runs the
// operations of one checkout one at a time) and for the repository second. Do is the only
// way to hold a part of a repository, and only for the length of a function. The context
// it gives that function says so: with it, Do for a second part and a gitops operation
// (which waits for its checkout) fail at once with ErrNested instead of waiting. A job
// that holds a part therefore waits for nothing of the app's, which is why none of this
// can deadlock.
package repolock

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
)

// Part is a part of a repository that two Git commands cannot change at the same time.
type Part string

const (
	// Config is .git/config. `git branch -D` writes it whatever the branch, and so does
	// whatever sets an upstream.
	Config Part = "config"
	// RemoteRefs is every remote-tracking ref: for a fetch without a refspec, and for a
	// pull, which also merges what its checkout's FETCH_HEAD says by then.
	RemoteRefs Part = "refs/remotes/"
)

// RemoteRef is the remote-tracking ref of remote's branch, for a fetch of that branch only.
func RemoteRef(remote, branch string) Part { return RemoteRefs + Part(remote+"/"+branch) }

// clashes reports whether p and q have something in common.
func (p Part) clashes(q Part) bool {
	in := func(p, q Part) bool { return q == RemoteRefs && strings.HasPrefix(string(p), string(RemoteRefs)) }
	return p == q || in(p, q) || in(q, p)
}

var (
	// ErrNested: the caller holds a part of a repository already.
	ErrNested = errors.New("already holding a repository")
	// ErrNoTurn: the caller's ctx ended while it waited, and nothing ran. It says nothing
	// about what the command would have found.
	ErrNoTurn = errors.New("another git command kept this repository busy")
	// ErrGaveWay: work in the background made room for someone who waits. It is the
	// context.Cause of its ctx.
	ErrGaveWay = errors.New("made way for another git command")
)

// Locks is who holds and who waits for the parts of every repository. One is shared by
// everything that runs Git.
type Locks struct {
	// OnWait, when set, is told that a job in dir has to wait for part. It has its place in
	// the queue by then. Set it before the first Do.
	OnWait func(dir string, part Part)

	mu sync.Mutex
	// claims are each repository's, in the order they were made. One has its turn when no
	// earlier one clashes with it.
	claims map[repoID][]*claim
}

type claim struct {
	repo    repoID
	part    Part
	giveWay func()        // ends its job; nil for a job that does not give way
	turn    chan struct{} // closed when it has its turn
}

func (c *claim) hasTurn() bool {
	select {
	case <-c.turn:
		return true
	default:
		return false
	}
}

// New returns Locks with nothing held.
func New() *Locks {
	return &Locks{claims: map[repoID][]*claim{}}
}

type heldKey struct{}

// Held reports whether ctx is one Do gave its function: waiting for a checkout or for a
// repository with it could wait for itself.
func Held(ctx context.Context) bool { return ctx.Value(heldKey{}) != nil }

// Do runs fn while no other Do changes part of the repository dir is in, in whichever of its
// checkouts. fn is the one Git command that needs it: not what leads up to it or follows
// from it. It runs without waiting when dir is in no repository, which is Git's to say.
//
// ctx bounds the wait, which then ends with ErrNoTurn and ctx's error. The worker slot ctx
// carries (WithSlot) is given back for as long as Do waits.
func (l *Locks) Do(ctx context.Context, dir string, part Part, fn func(context.Context) error) error {
	return l.do(ctx, dir, part, nil, fn)
}

// DoBackground is Do for work that nobody waits for and that is tried again later. It ends,
// with ErrGaveWay, as soon as a Do has to wait for it, whether it runs or waits itself.
func (l *Locks) DoBackground(ctx context.Context, dir string, part Part, fn func(context.Context) error) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	err := l.do(ctx, dir, part, func() { cancel(ErrGaveWay) }, fn)
	if err != nil && errors.Is(context.Cause(ctx), ErrGaveWay) {
		return ErrGaveWay
	}
	return err
}

func (l *Locks) do(ctx context.Context, dir string, part Part, giveWay func(), fn func(context.Context) error) error {
	if Held(ctx) {
		return fmt.Errorf("%w: %s of %s", ErrNested, part, dir)
	}
	repo, ok := identify(dir)
	if !ok {
		return fn(ctx)
	}
	c, err := l.wait(ctx, dir, claim{repo: repo, part: part, giveWay: giveWay})
	if err != nil {
		return fmt.Errorf("%w: %w", ErrNoTurn, err)
	}
	defer l.drop(c)
	return fn(context.WithValue(ctx, heldKey{}, true))
}

// wait returns want once it has its turn, with ctx's slot taken. Whoever waits for one of
// the two keeps hold of neither: not of a worker other repositories need, nor of a
// repository while the workers are busy elsewhere.
func (l *Locks) wait(ctx context.Context, dir string, want claim) (*claim, error) {
	c := l.claim(want)
	if c.hasTurn() {
		return c, nil
	}
	if l.OnWait != nil {
		l.OnWait(dir, want.part)
	}
	slot := slotOf(ctx)
	for {
		slot.Release()
		select {
		case <-c.turn:
		case <-ctx.Done():
			l.drop(c)
			return nil, ctx.Err()
		}
		if slot.try() {
			return c, nil
		}
		l.drop(c)
		if err := slot.take(ctx); err != nil {
			return nil, err
		}
		if c = l.claim(want); c.hasTurn() {
			return c, nil
		}
	}
}

// claim queues c, which has its turn at once when nothing is in its way, and tells the
// background work in its way to make room.
func (l *Locks) claim(c claim) *claim {
	l.mu.Lock()
	defer l.mu.Unlock()
	c.turn = make(chan struct{})
	for _, o := range l.claims[c.repo] {
		if c.giveWay == nil && o.giveWay != nil && o.part.clashes(c.part) {
			o.giveWay()
		}
	}
	l.claims[c.repo] = append(l.claims[c.repo], &c)
	l.turnsLocked(c.repo)
	return &c
}

// drop removes c, whether it had its turn or not.
func (l *Locks) drop(c *claim) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.claims[c.repo] = slices.DeleteFunc(l.claims[c.repo], func(o *claim) bool { return o == c })
	if len(l.claims[c.repo]) == 0 {
		delete(l.claims, c.repo)
	}
	l.turnsLocked(c.repo)
}

func (l *Locks) turnsLocked(repo repoID) {
	q := l.claims[repo]
	for i, c := range q {
		if !c.hasTurn() && !slices.ContainsFunc(q[:i], func(o *claim) bool { return o.part.clashes(c.part) }) {
			close(c.turn)
		}
	}
}
