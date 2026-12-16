package pageop

import (
	"context"
	"errors"
	"strings"
	"sync"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PRChecks, prChecks{d}) })
}

// prChecks is what the command pr.checks prints: the checks of a pull request, the one named
// or else that of the tab's thread.
type prChecks struct{ Deps }

func (prChecks) Normalize(a *pageapi.PRChecksArgs) error {
	if a.Repo == "" && a.Number == nil {
		if a.Thread == "" {
			return errors.New("name a pull request with repo and number")
		}
		return nil
	}
	target := pageapi.PullRequestTarget{Repo: a.Repo}
	if a.Number != nil {
		target.Number = *a.Number
	}
	if err := normalizeTarget(&target); err != nil {
		return err
	}
	a.Repo, a.Thread = target.Repo, "" // whoever asks
	return nil
}

func (p prChecks) Read(ctx context.Context, a pageapi.PRChecksArgs) (pageapi.PullRequestChecks, error) {
	slug, number := a.Repo, 0
	if a.Number != nil {
		number = int(*a.Number)
	} else {
		var ok bool
		if slug, number, ok = p.ThreadPullRequest(ctx, string(a.Thread)); !ok {
			return pageapi.PullRequestChecks{}, pageapi.Errorf(pageapi.NotFound, "the thread has no pull request")
		}
	}
	var from command.PullRequestChecksBackend = p.Gh
	if plugin.Followed(ctx) {
		from = followedChecks{p.PullRequests}
	}
	c, err := command.ReadPullRequestChecks(ctx, from, slug, number)
	if err != nil {
		return pageapi.PullRequestChecks{}, &pageapi.Error{Code: failure(err), Err: err}
	}
	out := pageapi.PullRequestChecks{
		Repo: c.Repo, Number: int32(c.Number), URL: c.URL, HeadSHA: c.HeadSHA, FetchedAt: c.FetchedAt, LastError: c.LastError,
		Checks: make([]pageapi.PullRequestCheck, len(c.Checks)), ChecksTruncated: c.ChecksTruncated,
	}
	for i, check := range c.Checks {
		out.Checks[i] = pageapi.PullRequestCheck(check)
	}
	return out, nil
}

// followedChecks are the checks for a watch. The store's polls have the counts, so it asks
// GitHub only when those moved, where one who reads once has them asked for if they are older
// than half a minute.
type followedChecks struct{ PullRequests }

func (f followedChecks) GetPullRequest(ctx context.Context, req *connect.Request[v1.GetPullRequestRequest]) (*connect.Response[v1.GetPullRequestResponse], error) {
	return f.PullRequestChecks(ctx, req)
}

func (p prChecks) Changes(a pageapi.PRChecksArgs) []plugin.Change {
	out := []plugin.Change{p.anotherViewer(), lease()}
	if a.Number != nil {
		return append(out, p.pullRequestMoved(pageapi.PullRequestTarget{Repo: a.Repo, Number: *a.Number}))
	}
	// A thread's pull request is the one of its branch, or the last one linked, so it can be
	// another one later. What may make it so happens often, and is a reason to read only if
	// it did.
	t := &threadTarget{find: func() (string, int, bool) { return p.ThreadPullRequest(context.Background(), string(a.Thread)) }}
	t.another()
	return append(out,
		plugin.On(p.Bus, func(e gh.PullRequestUpdated) bool { return t.another() || t.is(e.Slug, e.Number) }),
		plugin.On(p.Bus, func(gh.BranchPullRequestsUpdated) bool { return t.another() }),
		plugin.On(p.Bus, func(e project.Event) bool {
			_, ok := e.(project.WorktreeUpdated)
			return ok && t.another()
		}),
		plugin.On(p.Bus, func(e thread.Event) bool {
			switch e := e.(type) {
			case thread.Updated:
				return e.Thread.ID == string(a.Thread) && t.another()
			case thread.Removed:
				return e.ID == string(a.Thread)
			}
			return false
		}))
}

// threadTarget is the pull request that a thread is about, as it was when somebody last looked.
type threadTarget struct {
	find func() (slug string, number int, ok bool)

	mu     sync.Mutex
	slug   string
	number int
}

// another looks again, and reports whether it is another one than before.
func (t *threadTarget) another() bool {
	slug, number, _ := t.find()
	t.mu.Lock()
	defer t.mu.Unlock()
	changed := slug != t.slug || number != t.number
	t.slug, t.number = slug, number
	return changed
}

func (t *threadTarget) is(slug string, number int) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return number == t.number && strings.EqualFold(slug, t.slug)
}
