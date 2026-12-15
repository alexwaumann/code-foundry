package project

import (
	"context"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/repolock"
)

// The steps that change what a repository's checkouts share and Git does not make take
// turns (package repolock). Each holds the repository for one Git command, so nothing here
// may wait for a job, publish or call back while it does.

// deleteBranchRef runs `git branch -D`, which also drops the branch's section from
// .git/config.
func (g *Git) deleteBranchRef(ctx context.Context, m *projectMeta, branch string) error {
	return g.repos.Do(ctx, m.Path, repolock.Config, func(ctx context.Context) error {
		_, err := g.runner.Run(ctx, m.Path, "branch", "-D", branch)
		return err
	})
}

// trackBranch makes branch at its upstream ("origin/x"). `git worktree add` runs this very
// command first when the branch it makes has an upstream; on its own the repository is not
// held while the files are checked out and the post-checkout hook runs.
func (g *Git) trackBranch(ctx context.Context, m *projectMeta, branch, upstream string) error {
	return g.repos.Do(ctx, m.Path, repolock.Config, func(ctx context.Context) error {
		_, err := g.runner.Run(ctx, m.Path, "branch", "--track", branch, "refs/remotes/"+upstream)
		return err
	})
}

// forgetRemoteRef deletes a remote-tracking ref origin no longer has the branch of.
func (g *Git) forgetRemoteRef(ctx context.Context, m *projectMeta, branch string) {
	_ = g.repos.Do(ctx, m.Path, repolock.RemoteRef("origin", branch), func(ctx context.Context) error {
		_, err := g.runner.Run(ctx, m.Path, "update-ref", "-d", "refs/remotes/origin/"+branch)
		return err
	})
}

// FetchBranch fetches remote's branch into refs/remotes/<remote>/<branch> of the
// repository at dir. ctx bounds it, waiting for the other fetches of that ref included:
// the caller has an older copy to go on with.
//
// Without an older copy there is nothing to wait for (package repolock), and it asks at
// once: what the caller does next depends on whether remote has the branch. A caller that
// saw no ref and is told of an error looks again. Another command may have made the ref
// meanwhile, and then this one may have waited for it, in vain (repolock.ErrNoTurn).
//
// Threads started together fetch the same base. Those that waited while one of them asked
// the remote have its answer and do not ask again.
func (g *Git) FetchBranch(ctx context.Context, dir, remote, branch string) error {
	asked := time.Now()
	ref := remote + "/" + branch
	fetch := func(ctx context.Context) error {
		if g.lastFetch.startedAfter(dir, ref, asked) {
			return nil
		}
		started := time.Now()
		// An explicit refspec updates refs/remotes/<remote>/<branch> whatever the
		// remote's configured fetch refspec is; "+" because remote branches may be
		// force-pushed. FETCH_HEAD is left alone: a pull running in dir merges what it
		// says, so it would merge this branch.
		refspec := "+refs/heads/" + branch + ":refs/remotes/" + ref
		if _, err := g.runner.Run(ctx, dir, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", remote, refspec); err != nil {
			return err
		}
		g.lastFetch.set(dir, ref, started)
		g.log.Debug("fetched a branch", "dir", dir, "ref", ref, "took", time.Since(started))
		return nil
	}
	if !g.refExists(ctx, dir, "refs/remotes/"+ref) {
		return fetch(ctx)
	}
	return g.repos.Do(ctx, dir, repolock.RemoteRef(remote, branch), fetch)
}

// lastFetches is the last branch FetchBranch fetched in each repository, and when that
// fetch started.
type lastFetches struct {
	mu    sync.Mutex
	byDir map[string]lastFetch
}

type lastFetch struct {
	ref     string
	started time.Time
}

func (l *lastFetches) startedAfter(dir, ref string, t time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	last := l.byDir[dir]
	return last.ref == ref && last.started.After(t)
}

func (l *lastFetches) set(dir, ref string, started time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.byDir == nil {
		l.byDir = map[string]lastFetch{}
	}
	l.byDir[dir] = lastFetch{ref: ref, started: started}
}
