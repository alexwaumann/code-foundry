// Package gitops runs git and gh operations on worktrees: fetch, pull, push, pull request
// create and open.
//
// Operations in one checkout run one at a time, in request order, whichever of its
// directories they were started from (Checkout); different checkouts run in parallel on
// a bounded number of workers (operation.Executor, which also records each operation's
// commands and publishes its events). After fetch, pull, push and PR create the project
// store is asked to Refresh, so ahead/behind updates without waiting for its poll.
//
// Handing a worktree or a URL to another app is the desktop store's.
package gitops

import (
	"context"
	"errors"

	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// ErrNoRemote is returned by every operation for a worktree of a registered project that
// has no git remote (see LocalOnly). Other errors are operation.ErrInvalidArgument and
// operation.ErrClosed.
var ErrNoRemote = errors.New("repository has no remote")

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
	// Fetched says the upstream was fetched just now: the branch is fast-forwarded to it
	// as it is here. Not with Rebase.
	Fetched bool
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
	Fetch(ctx context.Context, o FetchOptions) (operation.Op, error)
	Pull(ctx context.Context, o PullOptions) (operation.Op, error)
	Push(ctx context.Context, o PushOptions) (operation.Op, error)
	CreatePR(ctx context.Context, o CreatePROptions) (operation.Op, error)
	OpenPR(ctx context.Context, worktreePath string) (operation.Op, error)
	// Busy reports whether an operation is queued or running in the checkout dir is in,
	// started from any of its directories.
	Busy(dir string) bool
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
