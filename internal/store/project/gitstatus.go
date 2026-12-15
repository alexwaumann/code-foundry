package project

import "github.com/alexwaumann/code-foundry/internal/bus"

// GitStatusReader is local git state alone, for readers that need nothing else of the
// project store: no registration, no managed-worktree records and no cleanup policy. It is
// a view of the current Snapshot, so a read costs no git process, no disk access and no
// request, however many readers there are.
type GitStatusReader interface {
	// GitStatus returns the project's checkouts, or false when no such project is
	// registered. GitStatusChanged says when to read again.
	GitStatus(projectID string) (GitStatus, bool)
}

var _ GitStatusReader = (*Git)(nil)

// GitStatusChanged is published on its own bus topic (it is no Event, so no existing feed
// sees it) after a snapshot in which a project's GitStatus may differ, its removal
// included. It carries no state: read GitStatus again.
type GitStatusChanged struct{ ProjectID string }

// GitState says how far a value can be trusted: a project's list of checkouts
// (GitStatus.State) or one checkout (Checkout.State).
type GitState string

// Git states.
const (
	// GitLoading: not read yet, this run or the last.
	GitLoading GitState = "loading"
	// GitCached: the last run's, not read yet this run.
	GitCached GitState = "cached"
	// GitCurrent: the last read succeeded.
	GitCurrent GitState = "current"
	// GitStale: the last read failed; this is the one before. Checkouts only: a failed
	// reconcile leaves no list to show.
	GitStale GitState = "stale"
	// GitUnavailable: the last read failed and there is nothing earlier.
	GitUnavailable GitState = "unavailable"
	// GitNone: the folder is not a git repository. Projects only.
	GitNone GitState = "not_git"
)

// GitStatus is one project's checkouts.
type GitStatus struct {
	State GitState
	// Checkouts has the main one first, then by path; empty unless State is GitCached or
	// GitCurrent.
	Checkouts []Checkout
}

// Checkout is one checkout of a repository.
type Checkout struct {
	// Path is the checkout's root, as Worktree.Path: absolute with symlinks resolved, what
	// commands take. It identifies the checkout within its project.
	Path     string
	Main     bool
	Branch   string // "" when detached
	Head     string // "" when Unborn
	Detached bool
	Unborn   bool // on a branch with no commit yet
	// State is of the fields below, which are zero when it is GitLoading or
	// GitUnavailable.
	State                                   GitState
	Staged, Modified, Untracked, Conflicted int
	Upstream                                string // "" when the branch has none
	// UpstreamGone: the branch has Upstream configured, but its ref does not exist (deleted
	// on the remote and pruned here, usually), so Ahead and Behind are 0 without meaning up
	// to date. Not told for an unborn branch.
	UpstreamGone  bool
	Ahead, Behind int // of Upstream
}

// GitStatus implements GitStatusReader.
func (g *Git) GitStatus(projectID string) (GitStatus, bool) {
	p, ok := g.Snapshot().Project(projectID)
	if !ok {
		return GitStatus{}, false
	}
	return gitStatusOf(p), true
}

func gitStatusOf(p Project) GitStatus {
	st := GitStatus{State: GitCurrent}
	switch {
	case p.Error != "":
		return GitStatus{State: GitUnavailable}
	case len(p.Worktrees) == 0:
		// Every reconcile that succeeds lists the main checkout, a plain folder's
		// included, so none ran. Before Git: a folder missing at startup has it unset.
		return GitStatus{State: GitLoading}
	case !p.Git:
		return GitStatus{State: GitNone}
	case p.Cached:
		st.State = GitCached
	}
	st.Checkouts = make([]Checkout, len(p.Worktrees))
	for i, w := range p.Worktrees {
		st.Checkouts[i] = checkoutOf(w)
	}
	return st
}

func checkoutOf(w Worktree) Checkout {
	c := Checkout{
		Path: w.Path, Main: w.IsMain, Branch: w.Branch, Head: w.Head, Detached: w.Detached,
		Unborn: w.Head == "" && w.Branch != "" && !w.Detached,
	}
	switch {
	case w.counts == statusUnread && w.Status.Error != "":
		c.State = GitUnavailable
		return c
	case w.counts == statusUnread:
		c.State = GitLoading
		return c
	case w.Status.Error != "":
		c.State = GitStale
	case w.counts == statusCached:
		c.State = GitCached
	default:
		c.State = GitCurrent
	}
	s := w.Status
	c.Staged, c.Modified, c.Untracked, c.Conflicted = s.Staged, s.Modified, s.Untracked, s.Conflicted
	c.Upstream, c.UpstreamGone, c.Ahead, c.Behind = s.Upstream, s.upstreamGone, s.Ahead, s.Behind
	return c
}

// statusSource is where a Worktree's Status was last read successfully. RefreshedAt cannot
// say: it is zero for a cached status and for none at all, and a failure sets it.
type statusSource uint8

const (
	statusUnread statusSource = iota
	statusCached              // by the last run (cache.go)
	statusLive                // by this run
)

// commitGitStatus is commit for a change GitStatus shows.
func (g *Git) commitGitStatus(projectID string, events func(*Snapshot) []Event) {
	g.commit(events)
	bus.Publish(g.bus, GitStatusChanged{ProjectID: projectID})
}
