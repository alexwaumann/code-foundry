// Package gitops runs git and gh operations on worktrees (fetch, pull, push, pull
// request create/open) and hands worktrees or URLs to other apps (editor, Finder,
// browser).
//
// Git operations in one checkout run one at a time, in request order, whichever of its
// directories they were started from (Checkout); different checkouts run in parallel on
// a bounded number of workers. Launching an app waits for no Git operation. Each
// operation has a deadline, runs with GIT_TERMINAL_PROMPT=0 and without a controlling
// terminal, and records every command it ran with its output. Queued, Started and
// Finished events are published on the bus (one topic, gitops.Event) and an immutable
// Snapshot holds the running and recent operations. After fetch, pull, push and PR
// create the project store is asked to Refresh, so ahead/behind updates without waiting
// for its poll.
//
// A failed operation is a result, not an error: methods return the finished Op with
// State Failed. Errors are reserved for bad requests (ErrInvalidArgument) and a closed
// store (ErrClosed).
package gitops

import (
	"context"
	"errors"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// Errors returned by Store methods. They are wrapped with detail; test with errors.Is.
var (
	ErrInvalidArgument = errors.New("invalid argument")
	ErrClosed          = errors.New("gitops store closed")
	// ErrNoRemote is returned by Fetch, Pull, Push, CreatePR and OpenPR for a worktree
	// of a registered project that has no git remote (see LocalOnly).
	ErrNoRemote = errors.New("repository has no remote")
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

func (k Kind) String() string {
	if n, ok := kindNames[k]; ok {
		return n
	}
	return "unspecified"
}

// Launch reports whether k only opens another app (the editor, Finder or the browser)
// and so reads and writes nothing in the checkout. Opening a pull request is not one: it
// reads the checked-out branch first.
func (k Kind) Launch() bool {
	return k == KindOpenEditor || k == KindReveal || k == KindOpenURL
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

// Finished reports whether s is a terminal state.
func (s State) Finished() bool { return s == StateSucceeded || s == StateFailed }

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
	// Output is every command run ("$ git ..."), with its output, capped at MaxOutput.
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
	// Queued: the op waits behind another op in the same checkout.
	Queued EventType = iota + 1
	// Started: the op is running.
	Started
	// Finished: the op succeeded or failed.
	Finished
)

// Event is published on the bus as bus.Publish[gitops.Event] whenever an op changes
// state. One topic keeps an op's events in order for every subscriber.
type Event struct {
	Type EventType
	Op   Op
}

// Snapshot is the store's current state. It is immutable once published.
type Snapshot struct {
	// Ops are queued and running ops first (oldest first), then up to KeepFinished
	// finished ops, newest first.
	Ops []Op
}

// FetchOptions configures Store.Fetch.
type FetchOptions struct {
	WorktreePath string
	// Remote names the remote to fetch; empty uses git's default.
	Remote string
	// Branch, with Remote, fetches only refs/heads/<Branch> into
	// refs/remotes/<Remote>/<Branch>, whatever the remote's configured refspec.
	Branch string
}

// PullOptions configures Store.Pull.
type PullOptions struct {
	WorktreePath string
	// Rebase runs `git pull --rebase` instead of `--ff-only`.
	Rebase bool
	// Title replaces the default title ("Pull <branch>"), e.g. for an automatic pull.
	Title string
}

// PushOptions configures Store.Push.
type PushOptions struct {
	WorktreePath string
	// ForceWithLease passes --force-with-lease.
	ForceWithLease bool
}

// CreatePROptions configures Store.CreatePR.
type CreatePROptions struct {
	WorktreePath string
	// Title defaults to the subject of HEAD's commit.
	Title string
	Body  string
	Draft bool
	// Base defaults to the GitHub repository's default branch (gh's default).
	Base string
}

// Store runs operations. The daemon's implementation is *Manager; a fake lives in
// gitops/gitopstest.
type Store interface {
	// Snapshot returns the current snapshot. It never returns nil.
	Snapshot() *Snapshot
	Fetch(ctx context.Context, o FetchOptions) (Op, error)
	Pull(ctx context.Context, o PullOptions) (Op, error)
	Push(ctx context.Context, o PushOptions) (Op, error)
	CreatePR(ctx context.Context, o CreatePROptions) (Op, error)
	OpenPR(ctx context.Context, worktreePath string) (Op, error)
	OpenEditor(ctx context.Context, o OpenOptions) (Op, error)
	// EditorApps lists the known editors installed as app bundles (cached; refresh
	// detects again).
	EditorApps(ctx context.Context, refresh bool) []EditorApp
	// AppIcons returns the icons of Finder (FinderBundleID) and the detected editors by
	// bundle id, as AppIconSize PNGs read from the installed bundles. An unknown id, or an
	// app whose icon cannot be read, is absent.
	AppIcons(ctx context.Context, bundleIDs []string) map[string][]byte
	Reveal(ctx context.Context, o OpenOptions) (Op, error)
	OpenURL(ctx context.Context, url string) (Op, error)
	// GitHubSlug returns the GitHub "owner/name" of the registered project containing
	// worktreePath, else of project projectID, else "".
	GitHubSlug(projectID, worktreePath string) string
	// LocalOnly reports whether the registered project containing worktreePath (else project
	// projectID) has no git remote. It is false for an unknown path or project and for a project
	// not yet (or not currently) reconciled, so it never hides an action by mistake.
	LocalOnly(projectID, worktreePath string) bool
}

// IsLocalOnly reports whether r is a reconciled repository with no git remote.
func IsLocalOnly(r project.Project) bool {
	return r.ID != "" && r.Error == "" && len(r.Worktrees) > 0 && len(r.Remotes) == 0
}

// Projects is the part of the project store gitops uses: the snapshot to map a path to its
// project (id, slug, branch), and Refresh or TouchNow after operations that move refs.
// *project.Git implements it.
type Projects interface {
	Snapshot() *project.Snapshot
	Refresh(ctx context.Context, id string) error
	// TouchNow reads one worktree again: a feature-branch push changes nothing in the
	// project's others.
	TouchNow(path string)
}

var _ Projects = (*project.Git)(nil)

// GitHub is the optional bridge from gitops to the GitHub store. It lets OpenPR
// answer immediately from cached pull requests without spawning gh, and lets Push
// and CreatePR trigger an immediate poll for the branch's pull requests and checks.
type GitHub interface {
	// OpenBranchPR returns the URL and number of an open pull request whose head
	// is branch in slug ("owner/name"), from the in-memory cache (no network or CLI).
	// ok is false on a cache miss.
	OpenBranchPR(slug, branch string) (url string, number int, ok bool)
	// NotifyBranchChanged tells the GitHub store that branch in slug was just
	// pushed or had a pull request created, so it watches the branch and polls promptly.
	NotifyBranchChanged(ctx context.Context, slug, branch string)
}
