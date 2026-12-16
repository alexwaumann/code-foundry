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

// Fetches after a merge. A merge moves the base branch on GitHub only, so the checkouts here
// go on saying that their work has not landed, with the counts of the old base, until a
// scheduled fetch. So the projects of the repository are fetched soon (project.FetchSoon).

// mergedFetchGap is how long after a project's last fetch a merge that somebody else made has
// it fetched again. Merges of many pull requests come to one fetch that way, and a busy
// repository to at most one in this time.
const mergedFetchGap = time.Minute

// projectFetcher is the part of the project store that fetches. *project.Git implements it.
type projectFetcher interface {
	FetchSoon(id string, gap time.Duration)
}

var _ projectFetcher = (*project.Git)(nil)

// fetchesAfter are the projects to fetch for e, with the gap to the last fetch of each. A
// merge made here fetches them all, as whoever made it is looking. One made elsewhere only
// matters to a checkout that shows its base or its branch, and every checkout shows how it
// stands to the default branch.
func fetchesAfter(e gh.PullRequestLanded, projects *project.Snapshot) map[string]time.Duration {
	out := map[string]time.Duration{}
	if projects == nil || e.Slug == "" {
		return out
	}
	for _, p := range projects.Projects {
		switch {
		case !strings.EqualFold(p.GitHubSlug, e.Slug):
		case e.Here:
			out[p.ID] = 0
		case e.BaseRef == p.DefaultBranch || hasBranch(p, e.BaseRef) || hasBranch(p, e.HeadRef):
			out[p.ID] = mergedFetchGap
		}
	}
	return out
}

// hasBranch reports whether a checkout of p is on branch, or on one that follows origin's.
func hasBranch(p project.Project, branch string) bool {
	for _, w := range p.Worktrees {
		if branch != "" && (w.Branch == branch || w.Status.Upstream == "origin/"+branch) {
			return true
		}
	}
	return false
}

// startMergedFetches has the projects of a repository fetched when a pull request there was
// merged. The returned func stops it.
func startMergedFetches(ctx context.Context, log *slog.Logger, projects func() *project.Snapshot, f projectFetcher, b *bus.Bus) func() {
	ctx, cancel := context.WithCancel(ctx)
	landed := bus.Subscribe[gh.PullRequestLanded](b, 256)
	var wg sync.WaitGroup
	wg.Go(func() {
		defer landed.Close()
		for {
			select {
			case <-ctx.Done():
				return
			case e, open := <-landed.C():
				if !open {
					return
				}
				for id, gap := range fetchesAfter(e, projects()) {
					log.Debug("fetching after a merge", "project", id, "slug", e.Slug, "number", e.Number, "here", e.Here)
					f.FetchSoon(id, gap)
				}
			}
		}
	})
	return func() {
		cancel()
		wg.Wait()
	}
}
