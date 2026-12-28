package pageop

import (
	"cmp"
	"context"
	"errors"
	"slices"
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
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PRGet, prGet{d}) })
}

// prGet is one pull request, the one named or else that of a thread. Its parts cost apart: the
// row is the GitHub store's record, which costs no request for a pull request that it knows;
// the checks are one request when they moved; the rest is the detail, which a watch has
// fetched as often as the app's own view of it does. What a call selects decides which it
// reads (plugin.Parted), so that a page that shows a row asks GitHub for nothing more. Where its
// tasks go (work) is the row and the app's threads, and asks GitHub for nothing either.
type prGet struct{ Deps }

// The parts of pr.get, the whole of it being "".
const (
	prPartRow    = "row"
	prPartChecks = "checks"
	prPartWork   = "work"
)

func (prGet) Normalize(a *pageapi.PRGetArgs) error {
	if a.Repo == "" && a.Number == nil {
		if a.Thread == "" {
			return errors.New("name a pull request with repo and number, or a thread")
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
	// With a pull request named, the thread is the one that asks, which work answers for. So
	// those who ask from different threads read apart, also a part that does not differ.
	a.Repo = target.Repo
	return nil
}

// Part is the row for fields of pullRequest alone, the checks for those with the commit's sha,
// checks and whether it is current, and the times of the fetch, work for work beside the row,
// and else the whole.
func (prGet) Part(fields []string) string {
	if len(fields) == 0 {
		return ""
	}
	checks, work := false, false
	for _, f := range fields {
		switch {
		case f == "pullRequest" || strings.HasPrefix(f, "pullRequest."):
		case f == "commit.sha" || f == "commit.current" || f == "commit.checks" || strings.HasPrefix(f, "commit.checks.") || f == "fetchedAt" || f == "error":
			checks = true
		case f == "work" || strings.HasPrefix(f, "work."):
			work = true
		default:
			return ""
		}
	}
	switch {
	case checks && work:
		return ""
	case checks:
		return prPartChecks
	case work:
		return prPartWork
	}
	return prPartRow
}

func (p prGet) Read(ctx context.Context, a pageapi.PRGetArgs) (pageapi.PullRequestDetail, error) {
	return p.ReadPart(ctx, a, "")
}

func (p prGet) ReadPart(ctx context.Context, a pageapi.PRGetArgs, part string) (pageapi.PullRequestDetail, error) {
	target, err := p.target(ctx, a)
	if err != nil {
		return pageapi.PullRequestDetail{}, err
	}
	// A watch gets what the polls bring: asking GitHub at each of its reads would be a poll of
	// its own, each answer a reason for the next.
	if !a.Fresh || plugin.Followed(ctx) {
		return p.readPart(ctx, a, target, part)
	}
	res, err := p.Gh.GetPullRequestDetail(ctx, connect.NewRequest(&v1.GetPullRequestDetailRequest{
		RepoSlug: target.Repo, Number: target.Number, Refresh: true,
	}))
	if err != nil {
		return pageapi.PullRequestDetail{}, &pageapi.Error{Code: failure(err), Err: err}
	}
	out, err := p.readPart(ctx, a, target, part)
	// A refresh that failed answers with the copy the app has. A copy that is still current
	// is read by others without an error, so this answer alone says that asking GitHub failed.
	if d := res.Msg.GetDetail(); err == nil && d.GetFetchFailed() {
		out.Error = d.GetLastError()
	}
	return out, err
}

// readPart is part of what the app has of the pull request, asking GitHub for nothing.
func (p prGet) readPart(ctx context.Context, a pageapi.PRGetArgs, target pageapi.PullRequestTarget, part string) (pageapi.PullRequestDetail, error) {
	failed := func(err error) error { return &pageapi.Error{Code: failure(err), Err: err} }
	switch part {
	case prPartRow, prPartChecks, prPartWork:
		pr, err := p.PullRequests.PullRequestSummary(ctx, target.Repo, int(target.Number))
		if err != nil {
			return pageapi.PullRequestDetail{}, failed(err)
		}
		out := pageapi.PullRequestDetail{PullRequest: pullRequestOf(pr)}
		if part != prPartChecks {
			// The selection leaves the commit out; what there is of it is the row's head.
			out.Commit = pageapi.PullRequestAtCommit{SHA: out.PullRequest.Head.SHA, Current: true}
			if part == prPartWork {
				out.Work = p.work(ctx, target, out.PullRequest, string(a.Thread), "", nil)
			}
			return out, nil
		}
		var from command.PullRequestChecksBackend = p.Gh
		if plugin.Followed(ctx) {
			from = followedChecks{p.PullRequests}
		}
		c, err := command.ReadPullRequestChecks(ctx, from, target.Repo, int(target.Number))
		if err != nil {
			return pageapi.PullRequestDetail{}, failed(err)
		}
		head := c.PullRequest.GetHeadSha()
		out.Commit = pageapi.PullRequestAtCommit{SHA: head, Current: strings.EqualFold(head, out.PullRequest.Head.SHA), Checks: c.Checks}
		out.FetchedAt, out.Error = c.FetchedAt, c.Error
		return out, nil
	}
	d, now, err := p.PullRequests.PullRequestDetail(ctx, target.Repo, int(target.Number))
	if err != nil {
		return pageapi.PullRequestDetail{}, failed(err)
	}
	out := detailOf(d, now)
	out.Work = p.work(ctx, target, out.PullRequest, string(a.Thread), "", nil)
	return out, nil
}

// work is where the tasks about the pull request go for the thread that asks, leaving out the
// thread of the agent that asks (self): command.RoutePRWork, which pr.task follows. clones is
// what to say of a clone when that is known already, nil to look at the projects.
func (p prGet) work(ctx context.Context, target pageapi.PullRequestTarget, pr pageapi.PullRequest, asker, self string, clones *string) pageapi.Work {
	slugs := []string{target.Repo}
	if pr.Repo != "" && !strings.EqualFold(pr.Repo, target.Repo) {
		slugs = append(slugs, pr.Repo)
	}
	n := int(target.Number)
	in := command.PRWorkInput{Head: pr.Head.SHA, Asker: asker, Self: self}
	if p.Threads != nil {
		snap := p.Threads.Snapshot()
		var linking []*v1.Thread
		for _, t := range snap.Threads {
			if threadLinks(t, slugs, n) {
				linking = append(linking, p.Threads.messages.Thread(t))
			}
		}
		in.Threads = command.PRWorkThreads(linking, thread.Known(snap.Threads), slugs, n)
	}
	switch {
	case clones != nil:
		in.Clones = *clones
	case p.Project != nil:
		// Projects that cannot be listed now say no clone, rather than one that may be there.
		if projects, err := p.Project.List(ctx); err == nil {
			in.Clones = command.PRWorkClones(projects, target.Repo, pr.Repo)
		}
	}
	return command.PRWorkPublic(command.RoutePRWork(in))
}

// threadLinks reports whether t links the pull request number under one of slugs.
func threadLinks(t thread.Thread, slugs []string, n int) bool {
	return slices.ContainsFunc(t.LinkedPullRequests, func(l thread.LinkedPullRequest) bool {
		return l.Number == n && slices.ContainsFunc(slugs, func(s string) bool { return strings.EqualFold(s, l.Slug) })
	})
}

// Keep leaves the thread of an agent that asks out of where the work goes: it asks in order to
// hand the work over, as pr.task has it. That thread is the read's key (DropKey).
func (p prGet) Keep(by command.Asker, a pageapi.PRGetArgs) (func(pageapi.PullRequestDetail) pageapi.PullRequestDetail, error) {
	if !by.Agent || by.Thread == "" {
		return nil, nil
	}
	return func(v pageapi.PullRequestDetail) pageapi.PullRequestDetail {
		if v.Work.Fix.Places == nil {
			return v // a part without work
		}
		target := pageapi.PullRequestTarget{Repo: cmp.Or(a.Repo, v.PullRequest.Repo), Number: v.PullRequest.Number}
		v.Work = p.work(context.Background(), target, v.PullRequest, string(a.Thread), by.Thread, &v.Work.Clones)
		return v
	}, nil
}

// DropKey is the agent's thread, which Keep leaves out.
func (prGet) DropKey(by command.Asker, _ pageapi.PRGetArgs) string { return by.Thread }

// target is the pull request that a is about.
func (p prGet) target(ctx context.Context, a pageapi.PRGetArgs) (pageapi.PullRequestTarget, error) {
	if a.Number != nil {
		return pageapi.PullRequestTarget{Repo: a.Repo, Number: *a.Number}, nil
	}
	slug, number, ok := p.ThreadPullRequest(ctx, string(a.Thread))
	if !ok {
		return pageapi.PullRequestTarget{}, pageapi.Errorf(pageapi.NotFound, "the thread has no pull request")
	}
	return pageapi.PullRequestTarget{Repo: slug, Number: int32(number)}, nil
}

// followedChecks are the checks for a watch. The store's polls have the counts, so it asks
// GitHub only when those moved, where one who reads once has them asked for if they are older
// than half a minute.
type followedChecks struct{ PullRequests }

func (f followedChecks) GetPullRequest(ctx context.Context, repoSlug string, number int) (*command.GetPullRequestResult, error) {
	return f.PullRequestChecks(ctx, repoSlug, number)
}

func (p prGet) Changes(a pageapi.PRGetArgs) []plugin.Change { return p.ChangesPart(a, "") }

func (p prGet) ChangesPart(a pageapi.PRGetArgs, part string) []plugin.Change {
	out := []plugin.Change{p.anotherViewer()}
	if part != "" {
		// The store polls a pull request that somebody follows for a while after each read.
		out = append(out, lease())
	} else {
		// As often as the app's own view of it reads (gui/frontend/src/stores/gh.ts). No poll
		// covers a pull request that is in no list, so only a read finds its copy too old. The
		// store decides: it asks GitHub at most once an interval, however many read.
		out = append(out, plugin.Every(gh.DefaultPollInterval))
	}
	if a.Number != nil {
		t := pageapi.PullRequestTarget{Repo: a.Repo, Number: *a.Number}
		// pullRequest is the row, whoever reads that. The store tells of the two apart for a
		// detail that it no longer has in memory.
		out = append(out, p.pullRequestMoved(t))
		if part == "" {
			// One that found nothing new still ends the refresh that the value shows, and moves
			// its time.
			out = append(out, p.detailFetched(t, true))
		}
		if part == "" || part == prPartWork {
			n := int(*a.Number)
			out = append(out, p.workMoved(func() int { return n })...)
		}
		return out
	}
	// A thread's pull request is the one of its branch, or the last one linked, so it can be
	// another one later. What may make it so happens often, and is a reason to read only if
	// it did.
	t := &threadTarget{find: func() (string, int, bool) { return p.ThreadPullRequest(context.Background(), string(a.Thread)) }}
	t.another()
	out = append(out,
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
	if part == "" {
		out = append(out, plugin.On(p.Bus, func(e gh.PullRequestDetailUpdated) bool { return t.is(e.Slug, e.Number) }))
	}
	if part == "" || part == prPartWork {
		out = append(out, p.workMoved(t.numberNow)...)
	}
	return out
}

// workMoved are what moves where the work goes (work): a thread that links a pull request of
// that number, or did when last seen, changed or went; a thread went, whose children are the
// user's then; a project came or went, which is a clone or not. Another repository's pull
// request of the same number reads once more for nothing; its slug may be an old name.
func (p prGet) workMoved(number func() int) []plugin.Change {
	var (
		mu     sync.Mutex
		linked = map[string]bool{}
	)
	links := func(t thread.Thread) bool {
		n := number()
		return slices.ContainsFunc(t.LinkedPullRequests, func(l thread.LinkedPullRequest) bool { return l.Number == n })
	}
	return []plugin.Change{
		plugin.On(p.Bus, func(e thread.Event) bool {
			mu.Lock()
			defer mu.Unlock()
			switch e := e.(type) {
			case thread.Updated:
				now, was := links(e.Thread), linked[e.Thread.ID]
				linked[e.Thread.ID] = now
				return now || was
			case thread.Removed:
				delete(linked, e.ID)
				return true
			}
			return false
		}),
		plugin.On(p.Bus, func(e project.Event) bool {
			switch e.(type) {
			case project.ProjectUpdated, project.ProjectRemoved:
				return true
			}
			return false
		}),
	}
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

// numberNow is the number of the pull request as it was when last looked at.
func (t *threadTarget) numberNow() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.number
}

func (t *threadTarget) is(slug string, number int) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return number == t.number && strings.EqualFold(slug, t.slug)
}
