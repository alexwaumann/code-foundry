package pageop_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// shownPage is one page with several watches, and the last value of each.
type shownPage struct {
	t     *testing.T
	w     *plugin.PageWatches
	names []string
	shows map[string]string // "" once there is none
}

// showing is a page that watches each of ops, "thread.list {}", in this order. Call it in a
// synctest bubble.
func showing(t *testing.T, d pageop.Deps, ops ...string) *shownPage {
	t.Helper()
	m := manager(t, d)
	w, err := m.WatchArtifactResources(t.Context(), "page")
	if err != nil {
		t.Fatal(err)
	}
	p := &shownPage{t: t, w: w, names: ops, shows: map[string]string{}}
	var start []plugin.PageWatch
	for i, op := range ops {
		// `pr.get {…} select pullRequest` selects that field, as a page that draws only it.
		call, fields, _ := strings.Cut(op, " select ")
		name, args, _ := strings.Cut(call, " ")
		start = append(start, plugin.PageWatch{ID: uint64(i + 1), Resource: name, ArgsJSON: args, Select: strings.Fields(fields)})
	}
	if err := m.ChangePageWatches("page", start, nil); err != nil {
		t.Fatal(err)
	}
	p.settle(nil)
	if len(p.shows) != len(ops) {
		t.Fatalf("at first it shows only %v", p.shows)
	}
	return p
}

// settle takes every message until nothing more comes, and calls each after every one with how
// many there were.
func (p *shownPage) settle(each func(message int)) (messages int) {
	for {
		select {
		case <-p.w.Changed():
			values, _ := p.w.Take()
			if len(values) == 0 {
				continue
			}
			messages++
			for _, v := range values {
				if p.shows[p.names[v.ID-1]] = string(v.Data); v.Err != nil {
					p.shows[p.names[v.ID-1]] = ""
				}
			}
			if each != nil {
				each(messages)
			}
		case <-time.After(time.Second):
			return messages
		}
	}
}

// A thread is in one of the two lists at each moment, whichever the page watches first, and what
// shows the thread itself says the same of it.
func TestThreadMovesBetweenListsInOneMessage(t *testing.T) {
	const open, archived, one = `thread.list {"limit":1000}`, `thread.list {"archived":"only","limit":1000}`, `thread.list {"thread":["s-0000000000a1"]}`
	const id = "s-0000000000a1"
	for _, order := range [][]string{{open, archived, one}, {one, archived, open}} {
		t.Run(order[0], func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				d := threadDeps()
				for i := range 20 {
					d.store.Put(thread.Thread{ID: fmt.Sprintf("s-%012x", i+0x1000), Name: "row"})
				}
				d.store.Put(thread.Thread{ID: id, Name: "one"})
				p := showing(t, d.Deps, order...)
				in := func(list string) (names []string) {
					var l struct{ Items []struct{ ID, Name string } }
					if err := json.Unmarshal([]byte(p.shows[list]), &l); err != nil {
						t.Fatal(err)
					}
					for _, th := range l.Items {
						if th.ID == id {
							names = append(names, th.Name)
						}
					}
					return names
				}
				for _, step := range []struct {
					what string
					do   func(context.Context) error
					want string // where it is, and its name
				}{
					{"rename", func(ctx context.Context) error { _, err := d.store.Rename(ctx, id, "two"); return err }, "[two] [] two"},
					{"archive", func(ctx context.Context) error { _, err := d.store.Archive(ctx, id, true); return err }, "[] [two] two archived"},
					{"restore", func(ctx context.Context) error { _, err := d.store.Archive(ctx, id, false); return err }, "[two] [] two"},
					{"archive again", func(ctx context.Context) error { _, err := d.store.Archive(ctx, id, true); return err }, "[] [two] two archived"},
					{"delete", func(ctx context.Context) error { return d.store.Remove(ctx, id) }, "[] [] two removed"},
				} {
					if err := step.do(t.Context()); err != nil {
						t.Fatal(err)
					}
					messages := p.settle(func(int) {
						var named struct {
							Items []struct{ Name, ArchivedAt, RemovedAt string }
						}
						own := "gone"
						if p.shows[one] != "" {
							if err := json.Unmarshal([]byte(p.shows[one]), &named); err != nil {
								t.Fatal(err)
							}
						}
						if len(named.Items) == 1 {
							th := named.Items[0]
							if own = th.Name; th.ArchivedAt != "" {
								own += " archived"
							}
							if th.RemovedAt != "" {
								own += " removed"
							}
						}
						if got := fmt.Sprint(in(open), " ", in(archived), " ", own); got != step.want {
							t.Errorf("%s: a message leaves the page with %s, want %s", step.what, got, step.want)
						}
					})
					if messages != 1 {
						t.Errorf("%s came in %d messages, want 1", step.what, messages)
					}
				}
			})
		})
	}
}

// oneRecord is a GitHub store with one pull request, o/r#7, that is in the dashboard.
type oneRecord struct {
	pageop.GitHub
	mu     sync.Mutex
	title  string
	behind time.Duration // how long it takes to read the detail
}

func (g *oneRecord) pr() *v1.PullRequest {
	g.mu.Lock()
	defer g.mu.Unlock()
	return &v1.PullRequest{Number: 7, RepoSlug: "o/r", Title: g.title, State: v1.PullRequestState_PULL_REQUEST_STATE_OPEN}
}

func (g *oneRecord) GetDashboard(context.Context, *connect.Request[v1.GetDashboardRequest]) (*connect.Response[v1.GetDashboardResponse], error) {
	return connect.NewResponse(&v1.GetDashboardResponse{Authored: []*v1.PullRequest{g.pr()}}), nil
}

func (g *oneRecord) PullRequestDetail(context.Context, string, int) (*v1.PullRequestDetail, *v1.PullRequest, error) {
	time.Sleep(g.behind)
	now := g.pr()
	return &v1.PullRequestDetail{PullRequest: now}, now, nil
}

func (g *oneRecord) GetViewer(context.Context, *connect.Request[v1.GetViewerRequest]) (*connect.Response[v1.GetViewerResponse], error) {
	return connect.NewResponse(&v1.GetViewerResponse{}), nil
}

func (g *oneRecord) PollLists(context.Context) error { return nil }

func (g *oneRecord) PullRequestSummary(context.Context, string, int) (*v1.PullRequest, error) {
	return g.pr(), nil
}

func (g *oneRecord) PullRequestChecks(ctx context.Context, repoSlug string, number int) (*command.GetPullRequestResult, error) {
	return &command.GetPullRequestResult{PullRequest: g.pr()}, nil
}

// rename is what a poll or a write does that finds another title: one change of the record,
// with the event of everything that shows it.
func (g *oneRecord) rename(b *bus.Bus, title string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.title = title
	bus.Commit(b, nil, bus.Of(gh.PullRequestDetailUpdated{Slug: "o/r", Number: 7}), bus.Of(gh.DashboardUpdated{}),
		bus.Of(gh.PullRequestUpdated{Slug: "o/r", Number: 7}))
}

// A pull request is the same wherever a page shows it.
func TestPullRequestChangesInOneMessage(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		g := &oneRecord{title: "title 0", behind: 30 * time.Millisecond}
		d.Gh, d.PullRequests = g, g
		p := showing(t, d, `pr.get {"repo":"o/r","number":7} select pullRequest`, `pr.list {}`, `pr.get {"repo":"o/r","number":7}`)
		for n := range 5 {
			title := fmt.Sprint("title ", n+1)
			g.rename(d.Bus, title)
			if messages := p.settle(func(int) {
				for op, value := range p.shows {
					if !strings.Contains(value, title) {
						t.Errorf("%s shows %s, want %s", op, value, title)
					}
				}
			}); messages != 1 {
				t.Errorf("%d messages, want 1", messages)
			}
		}
	})
}

// A provider that listened to the bus by itself would hear of a change at another time than the
// rest of the page.
func TestProvidersListenThroughThePool(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) == 0 {
		t.Fatal(files, err)
	}
	for _, file := range files {
		source, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasSuffix(file, "_test.go") && strings.Contains(string(source), "bus.Subscribe") {
			t.Errorf("%s subscribes to the bus: use plugin.On, and plugin.Tracked for what it has to remember", file)
		}
	}
}
