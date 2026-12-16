// Package operation is what the stores that run operations on the user's behalf share:
// gitops (git, and the pull request workflows) and desktop (the editor, Finder and the browser).
//
// Each store runs its operations on an Executor of its own, with its own workers, so one
// store's operations never wait for a worker another store holds. All of them record in
// one Journal, which draws the operation IDs, keeps the running and recent operations as
// one immutable Snapshot, and publishes every change on the bus (one topic, Event). A
// client therefore sees one list in one order, whichever store ran what.
//
// Every process runs with a deadline, without a controlling terminal and with
// GIT_TERMINAL_PROMPT=0 (ExecRunner); an operation records each command it ran with its
// output. A failed operation is a result, not an error: Submit returns the finished Op
// with State Failed. Errors are reserved for bad requests (ErrInvalidArgument) and a
// closed store (ErrClosed).
package operation

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// Errors every store of operations returns. They are wrapped with detail; test with
// errors.Is.
var (
	ErrInvalidArgument = errors.New("invalid argument")
	ErrClosed          = errors.New("the daemon is shutting down: no new operations")
)

// Kind is the kind of operation.
type Kind int

// Operation kinds. Values match codefoundry.v1.GitOpKind.
const (
	KindUnspecified Kind = iota
	KindFetch
	KindPull
	KindPush
	KindPRCreate
	KindPROpen
	KindOpenEditor
	KindReveal
	KindOpenURL
)

var kindNames = map[Kind]string{
	KindFetch: "fetch", KindPull: "pull", KindPush: "push", KindPRCreate: "pr-create",
	KindPROpen: "pr-open", KindOpenEditor: "open-editor", KindReveal: "reveal", KindOpenURL: "open-url",
}

// Git reports whether operations of the kind are the gitops store's and the pull request
// workflows', and not the desktop store's, which open something in another app.
func (k Kind) Git() bool { return k >= KindFetch && k <= KindPROpen }

func (k Kind) String() string {
	if n, ok := kindNames[k]; ok {
		return n
	}
	return "unspecified"
}

// State is an operation's lifecycle state. Values match codefoundry.v1.GitOpState.
type State int

// Operation states.
const (
	StateUnspecified State = iota
	StateQueued
	StateRunning
	StateSucceeded
	StateFailed
)

// Op is one operation and, once finished, its result. Ops are values: every event and
// snapshot carries a copy.
type Op struct {
	ID    string
	Kind  Kind
	State State
	// Title is a short display title, e.g. "Push alex/feature".
	Title string
	// WorktreePath is where the operation runs (symlinks resolved). Empty for open-url.
	WorktreePath string
	// ProjectID is the registered project containing WorktreePath, or empty.
	ProjectID string
	// Branch when the operation was requested, if known.
	Branch     string
	QueuedAt   time.Time
	StartedAt  time.Time
	FinishedAt time.Time
	Duration   time.Duration
	// Summary is one line describing the outcome.
	Summary string
	// Output is every command run ("$ git ..."), with its output, capped at MaxOutput. While
	// the op runs it is what there is so far: a command as it starts, what it printed as it ends.
	Output string
	// URL is a URL the operation produced or opened (pull request).
	URL string
}

// OK reports whether the operation succeeded.
func (o Op) OK() bool { return o.State == StateSucceeded }

// EventType says what happened to an Op.
type EventType int

// Event types.
const (
	// Queued: the op waits behind another op on the same lane (Request.Lane).
	Queued EventType = iota + 1
	// Started: the op is running.
	Started
	// Finished: the op succeeded or failed.
	Finished
)

// OutputChanged is published when a running op has more Output: as a command starts and as it
// ends. It is a topic of its own, since no state changes.
type OutputChanged struct{ ID string }

// Event is published on the bus as bus.Publish[operation.Event] whenever an op changes
// state. One topic keeps every store's events in order for every subscriber.
type Event struct {
	Type EventType
	Op   Op
}

// Forgotten is published after Finished when finished ops had to make room for that one: each
// of Ops is no longer in Snapshot.Ops, in Snapshot.Last, or in either.
type Forgotten struct{ Ops []Op }

// Snapshot is every store's current operations. It is immutable once published.
type Snapshot struct {
	// Ops are queued and running ops first (oldest first), then up to KeepFinished
	// finished ops, newest first.
	Ops []Op
	// Last is the last finished Git operation (Kind.Git) of each directory, newest first, also
	// after others have pushed it out of Ops. Of at most KeepLast directories.
	Last []Op
}

// Directory checks that path can be where an operation runs, an absolute path to an
// existing directory, and returns it with its symlinks resolved.
func Directory(path string) (string, error) {
	if path == "" {
		return "", fmt.Errorf("%w: worktree path is required", ErrInvalidArgument)
	}
	if !filepath.IsAbs(path) {
		return "", fmt.Errorf("%w: worktree path %q is not absolute", ErrInvalidArgument, path)
	}
	p, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return "", fmt.Errorf("%w: worktree path: %v", ErrInvalidArgument, err)
	}
	if fi, err := os.Stat(p); err != nil || !fi.IsDir() {
		return "", fmt.Errorf("%w: %s is not a directory", ErrInvalidArgument, path)
	}
	return p, nil
}
