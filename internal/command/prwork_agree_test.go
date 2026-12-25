package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// TestPullRequestWorkIsWhereTheTaskGoes holds pr.get's work and pr.task together: over the same
// threads, as the daemon has them (one store, read by the page operations and by the thread
// service), the place work names for a caller is where pr.task without --thread hands that
// caller's task.
func TestPullRequestWorkIsWhereTheTaskGoes(t *testing.T) {
	const (
		head = "bbbbbbb2222222222"
		old  = "aaaaaaa1111111111"
	)
	now := time.Now()
	link := func(id string, ago time.Duration) thread.Thread {
		return thread.Thread{ID: id, CreatedAt: now.Add(-time.Hour), LastActivityAt: now.Add(-ago),
			LinkedPullRequests: []thread.LinkedPullRequest{{Slug: "o/r", Number: 7, Source: thread.LinkManual}}}
	}
	review := func(id, at string, ago time.Duration) thread.Thread {
		th := link(id, ago)
		th.LinkedPullRequests[0].Role, th.LinkedPullRequests[0].ReviewHeadSHA, th.LinkedPullRequests[0].ReviewedAt = thread.LinkReview, at, now.Add(-ago)
		return th
	}
	archived := func(th thread.Thread) thread.Thread {
		th.ArchivedAt = now.Add(-time.Minute)
		return th
	}
	window := func(shows string) command.Context {
		return command.Context{Window: true, ActiveView: "thread", ActiveThreadID: shows}
	}
	agentOf := func(id string) command.Context { return command.Context{Agent: true, Thread: id, ActiveThreadID: id} }
	for _, tc := range []struct {
		name    string
		threads []thread.Thread
		callers []command.Context
	}{
		{name: "threads that link it, one a review of an earlier head",
			threads: []thread.Thread{link("s-mine", time.Minute), link("s-other", time.Hour), review("s-rev", old, 2*time.Hour)},
			callers: []command.Context{{}, window("s-mine"), window("s-other"), window("s-rev"), window("s-none"), agentOf("s-mine"), agentOf("s-rev")}},
		{name: "a review of this head, and an archived thread",
			threads: []thread.Thread{archived(link("s-mine", time.Minute)), review("s-rev", head, time.Hour), link("s-recent", time.Second)},
			callers: []command.Context{{}, window("s-mine"), window("s-rev"), agentOf("s-rev"), agentOf("s-mine")}},
		{name: "no thread links it",
			callers: []command.Context{{}, window("s-x"), agentOf("s-x")}},
	} {
		for _, c := range tc.callers {
			for _, kind := range []string{"checks", "review"} {
				t.Run(tc.name+"/"+callerName(c)+"/"+kind, func(t *testing.T) {
					reg, store := workAndTask(t, head, tc.threads)
					before := len(store.Snapshot().Threads)
					read := map[string]string{"repo": "o/r", "number": "7", "select": "work"}
					if c.Window {
						// As the window asks: its selection in the arguments (src/api/prWork.ts).
						read["thread"], c.ActiveThreadID = c.ActiveThreadID, ""
					}
					res, err := reg.Invoke(t.Context(), c, "pr.get", read)
					if err != nil {
						t.Fatal(err)
					}
					var got pageapi.PullRequestDetail
					if err := json.Unmarshal(res.JSON.(json.RawMessage), &got); err != nil {
						t.Fatal(err)
					}
					want := got.Work.Fix.Goes
					if kind == "review" {
						want = got.Work.Review.Goes
					}
					if c.Window {
						c.ActiveThreadID = read["thread"]
					}
					res, err = reg.Invoke(t.Context(), c, "pr.task", map[string]string{"repo": "o/r", "number": "7", "kind": kind})
					if err != nil {
						t.Fatal(err)
					}
					sent := res.JSON.(command.PRTaskResult)
					started := len(store.Snapshot().Threads) > before
					switch {
					case want.ThreadID == "" && !started:
						t.Errorf("work says a new thread; pr.task gave %#v", sent)
					case want.ThreadID != "" && (started || sent.ThreadID != want.ThreadID || sent.Opened != want.Opens || sent.Sent == want.Opens):
						t.Errorf("work says %#v; pr.task gave %#v (a new thread: %v)", want, sent, started)
					}
				})
			}
		}
	}
}

func callerName(c command.Context) string {
	switch {
	case c.Agent:
		return "the agent of " + c.Thread
	case c.Window:
		return "the window showing " + c.ActiveThreadID
	}
	return "nobody"
}

// workAndTask registers pr.get and pr.task over one thread store that has threads, as the daemon
// wires them, for a pull request o/r#7 at head with a checkout of its branch.
func workAndTask(t *testing.T, head string, threads []thread.Thread) (*command.Registry, *threadtest.Fake) {
	t.Helper()
	d := pageoptest.Deps()
	store := threadtest.New(d.Bus)
	for _, th := range threads {
		store.Put(th)
	}
	pr := &v1.PullRequest{Number: 7, Title: "Fix it", RepoSlug: "o/r", Url: "https://github.com/o/r/pull/7", HeadRef: "fix/it", BaseRef: "main", HeadSha: head}
	d.Threads = pageop.NewThreads(store, api.ThreadMessages())
	d.PullRequests = onePullRequest{pr}
	reg := command.NewRegistry()
	reg.SetData(pageData(t, d))
	if err := command.RegisterPullRequestGet(reg); err != nil {
		t.Fatal(err)
	}
	project := &commandtest.Project{Projects: []*v1.Project{{Id: "r1", GithubSlug: "o/r", Path: "/src/r", Worktrees: []*v1.Worktree{
		{Path: "/src/r", Branch: "main", IsMain: true},
		{Path: "/wt/fix-it", Branch: "fix/it"},
	}}}}
	if err := command.RegisterPullRequestThreads(reg, command.PullRequestThreadDeps{
		Gh: &commandtest.Gh{Detail: &v1.PullRequestDetail{PullRequest: pr}}, Project: project,
		Thread: api.NewThread(store, d.Bus), GitOps: &commandtest.GitOps{}, Emitter: &commandtest.Emitter{},
	}); err != nil {
		t.Fatal(err)
	}
	return reg, store
}

// onePullRequest is GitHub's copy with one pull request in it.
type onePullRequest struct{ pr *v1.PullRequest }

func (o onePullRequest) PullRequestSummary(_ context.Context, slug string, n int) (*v1.PullRequest, error) {
	if slug != o.pr.RepoSlug || n != int(o.pr.Number) {
		return nil, errors.New("no pull request")
	}
	return o.pr, nil
}

func (o onePullRequest) PullRequestDetail(ctx context.Context, slug string, n int) (*v1.PullRequestDetail, *v1.PullRequest, error) {
	pr, err := o.PullRequestSummary(ctx, slug, n)
	return &v1.PullRequestDetail{PullRequest: pr}, pr, err
}

func (onePullRequest) PullRequestChecks(context.Context, string, int) (*command.GetPullRequestResult, error) {
	return nil, errors.New("no checks")
}

func (onePullRequest) PollLists(context.Context) error { return nil }
