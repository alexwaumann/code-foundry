package daemon

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// Pushes that the app did not make: an agent's or a person's own `git push`. Git moves
// origin/<branch> in the checkout with it, so a checkout that is level with its upstream at
// another commit than before says what GitHub has now. The GitHub store is told and looks for
// itself whether that is news (gh.Store.HeadPushed): nearly always no pull request is open
// from the branch, or it has that head already, and nothing is asked of GitHub.
//
// A fetch that brings somebody else's push leaves the checkout behind its upstream, so it
// tells nothing. A pull of it does, once. What a checkout says when it is first seen is no
// news: its origin/<branch> may be from any time.

// pushedHeadDelay is how long the checkouts are left to settle after one changed. Branches
// pushed together are looked at together, and after a push of the app's own the poll that it
// asked for is under way by then.
const pushedHeadDelay = time.Second

// headPushes is the part of the GitHub store that is told. *gh.Store implements it.
type headPushes interface {
	HeadPushed(ctx context.Context, slug, head, sha string) bool
}

var _ headPushes = (*gh.Store)(nil)

// syncedHeads are the commits that the branches of the projects were last level with their
// upstream at, by the upstream's branch; "" for one that no checkout has been level with.
type syncedHeads map[headKey]string

// next are the branches whose upstream is at another commit than in h, and what to compare
// with the next time.
func (h syncedHeads) next(projects *project.Snapshot) (pushed map[headKey]string, now syncedHeads) {
	pushed, now = map[headKey]string{}, syncedHeads{}
	for _, p := range projects.Projects {
		if p.Cached || p.GitHubSlug == "" {
			continue
		}
		for _, w := range p.Worktrees {
			head, ok := strings.CutPrefix(w.Status.Upstream, "origin/")
			if !ok || head == p.DefaultBranch || w.Detached || w.Head == "" || w.Status.RefreshedAt.IsZero() || w.Status.Error != "" {
				continue
			}
			k := headKey{strings.ToLower(p.GitHubSlug), head}
			was, seen := h[k]
			if _, done := now[k]; !done {
				now[k] = was
			}
			if w.Status.Ahead != 0 || w.Status.Behind != 0 || w.Head == was {
				continue
			}
			now[k] = w.Head
			if seen {
				pushed[k] = w.Head
			}
		}
	}
	return pushed, now
}

// startPushedHeads tells prs of pushes by what the checkouts say, delay after one changed.
// The returned func stops it.
func startPushedHeads(ctx context.Context, log *slog.Logger, projects func() *project.Snapshot, prs headPushes, b *bus.Bus, delay time.Duration) func() {
	ctx, cancel := context.WithCancel(ctx)
	changed := bus.Subscribe[project.Event](b, 256)
	_, heads := syncedHeads{}.next(projects())
	var wg sync.WaitGroup
	wg.Go(func() {
		defer changed.Close()
		var due <-chan time.Time
		for {
			select {
			case <-ctx.Done():
				return
			case ev, open := <-changed.C():
				if !open {
					return
				}
				if _, ok := ev.(project.WorktreeUpdated); ok && due == nil {
					due = time.After(delay)
				}
			case <-due:
				due = nil
				var pushed map[headKey]string
				pushed, heads = heads.next(projects())
				for k, sha := range pushed {
					if prs.HeadPushed(ctx, k.slug, k.head, sha) {
						log.Debug("asked GitHub about a push", "slug", k.slug, "branch", k.head)
					}
				}
			}
		}
	})
	return func() {
		cancel()
		wg.Wait()
	}
}
