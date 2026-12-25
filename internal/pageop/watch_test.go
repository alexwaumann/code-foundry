package pageop_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// manager is a plugin store whose page operations d's providers answer.
func manager(t *testing.T, d pageop.Deps, change ...func(*plugin.Options)) *plugin.Manager {
	t.Helper()
	o := plugin.Options{
		Dir: t.TempDir(), DataDir: t.TempDir(), LogDir: t.TempDir(), DB: dbtest.Open(t), Commands: command.NewRegistry(), Bus: d.Bus,
		Providers: providers(t, d),
	}
	for _, f := range change {
		f(&o)
	}
	m, err := plugin.New(o)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	return m
}

// askedGitHub keeps what it is asked, in words, and answers with nothing.
type askedGitHub struct {
	pageop.GitHub
	mu    sync.Mutex
	asked []string
}

func ask[T any](g *askedGitHub, format string, args ...any) (*connect.Response[T], error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.asked = append(g.asked, fmt.Sprintf(format, args...))
	return connect.NewResponse(new(T)), nil
}

func (g *askedGitHub) GetViewer(context.Context, *connect.Request[v1.GetViewerRequest]) (*connect.Response[v1.GetViewerResponse], error) {
	return ask[v1.GetViewerResponse](g, "viewer")
}

func (g *askedGitHub) GetDashboard(_ context.Context, q *connect.Request[v1.GetDashboardRequest]) (*connect.Response[v1.GetDashboardResponse], error) {
	return ask[v1.GetDashboardResponse](g, "dashboard projects=%t", q.Msg.GetWatchProjects())
}

func (g *askedGitHub) GetBranchPullRequests(_ context.Context, q *connect.Request[v1.GetBranchPullRequestsRequest]) (*connect.Response[v1.GetBranchPullRequestsResponse], error) {
	return ask[v1.GetBranchPullRequestsResponse](g, "branch %s %s", q.Msg.GetRepoSlug(), q.Msg.GetHeadRef())
}

func (g *askedGitHub) ListReviewerCandidates(_ context.Context, q *connect.Request[v1.ListReviewerCandidatesRequest]) (*connect.Response[v1.ListReviewerCandidatesResponse], error) {
	return ask[v1.ListReviewerCandidatesResponse](g, "reviewers %s#%d %q", q.Msg.GetRepoSlug(), q.Msg.GetNumber(), q.Msg.GetQuery())
}

func (g *askedGitHub) GetPullRequest(_ context.Context, repoSlug string, number int) (*command.GetPullRequestResult, error) {
	res, err := ask[command.GetPullRequestResult](g, "checks now %s#%d", repoSlug, number)
	return res.Msg, err
}

func (g *askedGitHub) GetRepoActivity(_ context.Context, q *connect.Request[v1.GetRepoActivityRequest]) (*connect.Response[v1.GetRepoActivityResponse], error) {
	return ask[v1.GetRepoActivityResponse](g, "activity %s", q.Msg.GetRepoSlug())
}

// PullRequestSummary, PullRequestDetail and PullRequestChecks are pageop.PullRequests.
func (g *askedGitHub) PullRequestSummary(_ context.Context, slug string, number int) (*v1.PullRequest, error) {
	res, err := ask[v1.PullRequest](g, "summary %s#%d", slug, number)
	return res.Msg, err
}

func (g *askedGitHub) PullRequestDetail(_ context.Context, slug string, number int) (*v1.PullRequestDetail, *v1.PullRequest, error) {
	res, err := ask[v1.PullRequestDetail](g, "detail %s#%d", slug, number)
	return res.Msg, &v1.PullRequest{}, err
}

func (g *askedGitHub) PullRequestChecks(_ context.Context, repoSlug string, number int) (*command.GetPullRequestResult, error) {
	res, err := ask[command.GetPullRequestResult](g, "checks %s#%d", repoSlug, number)
	return res.Msg, err
}

func (g *askedGitHub) PollLists(context.Context) error {
	_, err := ask[struct{}](g, "poll")
	return err
}

// takeAsked is what it was asked since the last time.
func (g *askedGitHub) takeAsked() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := g.asked
	g.asked = nil
	return out
}

// Each watch reads again at what may change its value and at nothing else. One of something
// that the GitHub store polls only while somebody reads it reads it twice in the time after
// which the store would stop, or it would go stale on the page. A whole pull request, which no
// poll need cover, is read as often as the app's own view of it does.
func TestWatches(t *testing.T) {
	detail := func(slug string, number int, unchanged bool) gh.PullRequestDetailUpdated {
		return gh.PullRequestDetailUpdated{Slug: slug, Number: number, Unchanged: unchanged}
	}
	// All that the GitHub store publishes about what a page can watch.
	events := map[string]func(*bus.Bus) int{
		"another viewer":             publish(gh.ViewerUpdated{}),
		"the dashboard":              publish(gh.DashboardUpdated{}),
		"a poll":                     publish(gh.Polled{}),
		"the branch":                 publish(gh.BranchPullRequestsUpdated{Slug: "o/r", HeadRef: "topic"}),
		"another branch":             publish(gh.BranchPullRequestsUpdated{Slug: "o/r", HeadRef: "other"}),
		"another repo's branch":      publish(gh.BranchPullRequestsUpdated{Slug: "o/other", HeadRef: "topic"}),
		"the pull request":           publish(detail("o/r", 7, false)),
		"the pull request unchanged": publish(detail("o/r", 7, true)),
		"another pull request":       publish(detail("o/r", 8, false)),
		"another repo's":             publish(detail("o/other", 7, false)),
		"its record":                 publish(gh.PullRequestUpdated{Slug: "o/r", Number: 7}),
		"another record":             publish(gh.PullRequestUpdated{Slug: "o/r", Number: 8}),
		"another repo's record":      publish(gh.PullRequestUpdated{Slug: "o/other", Number: 7}),
		"the repo":                   publish(gh.RepoActivityUpdated{Slug: "o/r"}),
		"another repo":               publish(gh.RepoActivityUpdated{Slug: "o/other"}),
		"a change of it":             publish(gh.PullRequestChanged{Slug: "o/r", Number: 7}),
	}
	tested := map[string]bool{ // in their own files
		"worktree.list": true, "git.changes": true, "git.branch.list": true, "file.stat": true,
		"workspace.list": true,
		"ember.status":   true, "ember.task.list": true, "ember.request.list": true, "ember.request.messages": true, "ember.followup.list": true,
		"ember.memory.list": true, "ember.task.versions": true, "ember.archive.list": true, "memory.list": true, "search.list": true,
		"dictation.status": true, "dictation.vocabulary.list": true, "request.list": true,
		"action.list": true, "action.get": true, "action.last": true, "action.runs": true, "action.run.get": true, "action.run.output": true,
		"terminal.list": true, "terminal.get": true, "terminal.text": true,
		"plugin.logs": true, "plugin.menu": true, "daemon.capabilities": true,
		"artifact.list": true,
	}
	for _, tc := range threadWatches {
		tested[tc.op] = true
	}
	for _, w := range appWatches {
		tested[w.op] = true
	}
	const lease = gh.DefaultHotLease / 2
	for _, tc := range []struct {
		op, args string
		fields   []string
		asks     []string // at each read
		at       []string
		every    time.Duration
	}{
		{"pr.list", `{}`, nil, []string{"viewer", "dashboard projects=false"}, []string{"a poll", "another viewer", "the dashboard"}, 0},
		{"pr.list", `{"relation":"project"}`, nil, []string{"viewer", "dashboard projects=true"}, []string{"a poll", "another viewer", "the dashboard"}, lease},
		{"pr.list", `{"repo":"O/R","branch":" topic "}`, nil, []string{"viewer", "branch o/r topic"}, []string{"another viewer", "the branch"}, lease},
		{"pr.get", `{"repo":"O/R","number":7}`, nil, []string{"detail o/r#7"}, []string{"another viewer", "its record", "the pull request", "the pull request unchanged"}, time.Minute},
		// A page that draws a row costs what that row does, and one with its checks those too.
		{"pr.get", `{"repo":"O/R","number":7}`, []string{"pullRequest"}, []string{"summary o/r#7"}, []string{"another viewer", "its record"}, lease},
		{"pr.get", `{"repo":"O/R","number":7}`, []string{"pullRequest.title", "commit.checks"}, []string{"summary o/r#7", "checks o/r#7"}, []string{"another viewer", "its record"}, lease},
		// The activity of a project's repository is what the polls find; its record is not.
		{"project.list", `{}`, nil, []string{"activity o/r"}, []string{"a poll", "another viewer", "the dashboard", "the repo"}, 0},
		{"project.list", `{"project":"p-1"}`, []string{"items.activity.recentlyMerged"}, []string{"activity o/r"}, []string{"a poll", "another viewer", "the dashboard", "the repo"}, 0},
		{"project.list", `{}`, []string{"items.name"}, nil, nil, 0},
		{"pr.reviewers", `{"repo":"O/R","number":7,"query":" a b"}`, nil, []string{`reviewers o/r#7 " a b"`}, []string{"another viewer", "the pull request"}, 0},
	} {
		tested[tc.op] = true
		t.Run(tc.op+" "+tc.args+" "+strings.Join(tc.fields, ","), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				d, github := deps(), &askedGitHub{}
				d.Gh, d.PullRequests = github, github
				d.Project = onRepo{d.Project}
				m := manager(t, d)
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				if _, err := m.WatchData(ctx, plugin.DataCall{Resource: tc.op, Args: tc.args, Select: tc.fields}); err != nil {
					t.Fatal(err)
				}
				want := func(when string, reads int) {
					t.Helper()
					synctest.Wait()
					if got := github.takeAsked(); !slices.Equal(got, slices.Repeat(tc.asks, reads)) {
						t.Errorf("%s: asked %q, want %d times %q", when, got, reads, tc.asks)
					}
				}
				want("at first", 1)
				for name, event := range events {
					event(d.Bus)
					want("after "+name, map[bool]int{true: 1}[slices.Contains(tc.at, name)])
				}
				reads := func(in time.Duration) int {
					if tc.every == 0 {
						return 0
					}
					return int(in / tc.every)
				}
				time.Sleep(gh.DefaultHotLease - time.Second)
				want("before the store's lease ends", reads(gh.DefaultHotLease-time.Second))
				time.Sleep(10*gh.DefaultHotLease + time.Second)
				want("ten leases later", reads(11*gh.DefaultHotLease)-reads(gh.DefaultHotLease-time.Second))

				cancel()
				synctest.Wait()
				for name, event := range events {
					if n := event(d.Bus); n != 0 {
						t.Errorf("%d still listen for %s after the page left", n, name)
					}
				}
				time.Sleep(10 * gh.DefaultHotLease)
				want("after the page left", 0)
			})
		})
	}
	for _, op := range pageapi.Operations() {
		if op.Watch && !tested[op.Name] && !strings.HasPrefix(op.Name, "companion.") {
			t.Errorf("%s can be watched and has no case", op.Name)
		}
	}
}

// onRepo is Projects with one project, p-1, on GitHub as o/r.
type onRepo struct{ pageop.Projects }

func (onRepo) Get(_ context.Context, id string) (*v1.Project, error) {
	if id != "p-1" {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("no project"))
	}
	return &v1.Project{Id: id, Name: "p", GithubSlug: "o/r"}, nil
}

func (p onRepo) List(ctx context.Context) ([]*v1.Project, error) {
	one, err := p.Get(ctx, "p-1")
	return []*v1.Project{one}, err
}

func publish[T any](event T) func(*bus.Bus) int {
	return func(b *bus.Bus) int { return bus.Publish(b, event) }
}

// Without a target the checks are those of the thread's pull request, which can be another one
// later: a push opens one for the branch, the branch is another, an agent links one. The watch
// goes over to it then, and reads for nothing else that happens to the thread.
func TestWatchChecksOfAThread(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d, github := deps(), &askedGitHub{}
		d.Gh, d.PullRequests = github, github
		var number atomic.Int32
		d.ThreadPullRequest = func(_ context.Context, id string) (string, int, bool) {
			n := int(number.Load())
			return "O/R", n, id == "s-1" && n > 0
		}
		m := manager(t, d)
		values, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "pr.get", Thread: "s-1", Select: []string{"commit.checks"}})
		if err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		if got := <-values; plugin.ReadErrorCode(got.Err) != pageapi.NotFound {
			t.Errorf("first: %s %v", got.Data, got.Err)
		}
		updated := publish[thread.Event](thread.Updated{Thread: thread.Thread{ID: "s-1"}})
		record := func(slug string, n int) func(*bus.Bus) int {
			return publish(gh.PullRequestUpdated{Slug: slug, Number: n})
		}
		for _, step := range []struct {
			name   string
			number int32
			event  func(*bus.Bus) int
			asked  []string
		}{
			{"a thread that changed otherwise", 0, updated, nil},
			{"a pull request of the branch", 7, publish(gh.BranchPullRequestsUpdated{Slug: "o/r", HeadRef: "topic"}), []string{"summary O/R#7", "checks O/R#7"}},
			{"the same", 7, updated, nil},
			{"its record", 7, record("o/r", 7), []string{"summary O/R#7", "checks O/R#7"}},
			{"another record", 7, record("o/r", 8), nil},
			{"another thread", 8, publish[thread.Event](thread.Updated{Thread: thread.Thread{ID: "s-2"}}), nil},
			{"one that was linked", 8, updated, []string{"summary O/R#8", "checks O/R#8"}},
			{"another branch", 9, publish[project.Event](project.WorktreeUpdated{}), []string{"summary O/R#9", "checks O/R#9"}},
			{"its record then", 9, record("o/r", 9), []string{"summary O/R#9", "checks O/R#9"}},
			{"the record of the one before", 9, record("o/r", 7), nil},
		} {
			number.Store(step.number)
			step.event(d.Bus)
			synctest.Wait()
			if got := github.takeAsked(); !slices.Equal(got, step.asked) {
				t.Errorf("%s: asked %q, want %q", step.name, got, step.asked)
			}
		}
	})
}

// Who reads the checks once wants them as they are now; a watch is told when they moved, so it
// takes what the store has.
func TestChecksOnceAreFetched(t *testing.T) {
	d, github := deps(), &askedGitHub{}
	d.Gh, d.PullRequests = github, github
	m := manager(t, d)
	if res := m.ReadData(t.Context(), plugin.DataCall{Resource: "pr.get", Args: `{"repo":"o/r","number":7}`, Select: []string{"commit.checks"}}); res.Err != nil {
		t.Fatal(res.Err)
	}
	if got, want := github.takeAsked(), []string{"summary o/r#7", "checks now o/r#7"}; !slices.Equal(got, want) {
		t.Errorf("asked %q, want %q", got, want)
	}
}

// polledGitHub has the same pull request each time it is asked, with the time of that poll.
type polledGitHub struct{ askedGitHub }

func (*polledGitHub) GetDashboard(context.Context, *connect.Request[v1.GetDashboardRequest]) (*connect.Response[v1.GetDashboardResponse], error) {
	now := timestamppb.Now()
	return connect.NewResponse(&v1.GetDashboardResponse{
		Authored: []*v1.PullRequest{{RepoSlug: "o/r", Number: 7, Title: "One"}}, FetchedAt: now, ProjectsFetchedAt: now,
		ProjectOpen: &v1.ProjectPullRequests{PullRequests: []*v1.PullRequest{{RepoSlug: "o/r", Number: 8, Title: "Two"}}, TotalCount: 1},
	}), nil
}

// What the declaration of pr.list promises: a page that does not select the times hears
// nothing of a poll that found nothing new.
func TestDashboardWithoutItsTimes(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		d.Gh = &polledGitHub{}
		m := manager(t, d)
		watch := func(fields ...string) <-chan plugin.ResourceSnapshot {
			ch, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "pr.list", Args: `{"relation":"project"}`, Select: fields})
			if err != nil {
				t.Fatal(err)
			}
			synctest.Wait()
			<-ch
			return ch
		}
		whole, rows := watch(), watch("items")
		time.Sleep(gh.DefaultPollInterval)
		bus.Publish(d.Bus, gh.Polled{})
		time.Sleep(time.Second)
		synctest.Wait()
		if len(whole) != 1 {
			t.Error("a watch of all of it did not hear of the poll")
		}
		if len(rows) != 0 {
			t.Errorf("a watch of the rows was sent %s", told(<-rows))
		}
	})
}
