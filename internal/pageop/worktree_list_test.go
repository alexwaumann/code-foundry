package pageop_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/terminal/terminaltest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const sha = "0123456789012345678901234567890123456789"

func TestWorktreeListResults(t *testing.T) {
	at := time.Date(2026, 12, 15, 10, 0, 0, 0, time.FixedZone("CST", -6*3600))
	row := func(edit func(*project.Checkout)) []project.Checkout {
		c := project.Checkout{Path: "/p", Main: true, Branch: "main", Head: sha, State: project.GitCurrent}
		edit(&c)
		return []project.Checkout{c}
	}
	const (
		open  = `{"items":[`
		main  = `{"project":"p-1","path":"/p","main":true,"managed":false,"branch":"main","head":"` + sha + `",`
		clean = `"status":{"staged":0,"modified":0,"untracked":0,"conflicted":0`
		kept  = `,"cleanup":{"removable":false},"setup":[],"operations":[]`
	)
	for _, tc := range []struct {
		name string
		st   project.GitStatus
		want string // or "code: text"
	}{
		{"everything", project.GitStatus{State: project.GitCurrent, DefaultBranch: "main", Remotes: []string{"fork", "origin"}, Checkouts: []project.Checkout{
			{Path: "/p", Main: true, Branch: "main", Head: sha, State: project.GitCurrent, Upstream: "origin/main", Behind: 2, BaseRef: "origin/main", BaseBehind: 2, Landed: true, Cleanup: project.CheckoutCleanup{Reason: "main worktree"}},
			{Path: "/w", Managed: true, Head: sha, Detached: true, State: project.GitStale, Error: "git status: exit 128", ReadAt: at,
				Staged: 1, Modified: 2, Untracked: 3, Conflicted: 4, Upstream: "origin/f", Ahead: 5, Behind: 6, BaseRef: "origin/main", BaseAhead: 7, BaseBehind: 8,
				Operation: project.OpRebase, OperationStep: 2, OperationTotal: 9, OperationBranch: "f",
				Cleanup: project.CheckoutCleanup{Removable: true, Reason: "branch is in origin/main"}},
		}}, open + main +
			`"state":"current",` + clean + `,"upstream":{"name":"origin/main","gone":false,"ahead":0,"behind":2},"base":{"name":"origin/main","ahead":0,"behind":2,"landed":true}},"cleanup":{"removable":false,"reason":"main worktree"},"setup":[],"operations":[]},` +
			`{"project":"p-1","path":"/w","main":false,"managed":true,"head":"` + sha + `","state":"stale","error":"git status: exit 128","readAt":"2026-12-15T16:00:00Z",` +
			`"status":{"staged":1,"modified":2,"untracked":3,"conflicted":4,"upstream":{"name":"origin/f","gone":false,"ahead":5,"behind":6},` +
			`"base":{"name":"origin/main","ahead":7,"behind":8,"landed":false},"operation":{"kind":"rebase","step":2,"total":9,"branch":"f"}},"cleanup":{"removable":true,"reason":"branch is in origin/main"},"setup":[],"operations":[]}]}`},
		{"clean, local only", project.GitStatus{State: project.GitCurrent, Checkouts: row(func(*project.Checkout) {})},
			open + main + `"state":"current",` + clean + `}` + kept + `}]}`},
		{"detached", project.GitStatus{State: project.GitCurrent, Checkouts: row(func(c *project.Checkout) { c.Branch, c.Detached = "", true })},
			open + `{"project":"p-1","path":"/p","main":true,"managed":false,"head":"` + sha + `","state":"current",` + clean + `}` + kept + `}]}`},
		{"no commit yet", project.GitStatus{State: project.GitCurrent, Checkouts: row(func(c *project.Checkout) { c.Head, c.Unborn = "", true })},
			open + `{"project":"p-1","path":"/p","main":true,"managed":false,"branch":"main","state":"current",` + clean + `}` + kept + `}]}`},
		{"upstream deleted", project.GitStatus{State: project.GitCurrent, Checkouts: row(func(c *project.Checkout) { c.Upstream, c.UpstreamGone = "origin/main", true })},
			open + main + `"state":"current",` + clean + `,"upstream":{"name":"origin/main","gone":true,"ahead":0,"behind":0}}` + kept + `}]}`},
		{"a merge", project.GitStatus{State: project.GitCurrent, Checkouts: row(func(c *project.Checkout) { c.Operation, c.Conflicted = project.OpMerge, 1 })},
			open + main + `"state":"current","status":{"staged":0,"modified":0,"untracked":0,"conflicted":1,"operation":{"kind":"merge"}}` + kept + `}]}`},
		{"status not read yet", project.GitStatus{State: project.GitCurrent, Checkouts: row(func(c *project.Checkout) { c.State = project.GitLoading })},
			open + main + `"state":"loading"` + kept + `}]}`},
		{"status never read", project.GitStatus{State: project.GitCurrent, Checkouts: row(func(c *project.Checkout) { c.State, c.Error = project.GitUnavailable, "boom" })},
			open + main + `"state":"unavailable","error":"boom"` + kept + `}]}`},
		{"from the last run", project.GitStatus{State: project.GitCached, Checkouts: row(func(c *project.Checkout) { c.State, c.ReadAt = project.GitCached, at })},
			open + main + `"state":"cached","readAt":"2026-12-15T16:00:00Z",` + clean + `}` + kept + `}]}`},
		// Its folder, which the project has.
		{"not Git", project.GitStatus{State: project.GitNone},
			open + `{"project":"p-1","path":"/src/p-1","main":true,"managed":false,"state":"not-git","cleanup":{"removable":false},"setup":[],"operations":[]}]}`},
		{"not read yet", project.GitStatus{State: project.GitLoading}, `unavailable: the project's checkouts have not been read yet`},
		{"failed", project.GitStatus{State: project.GitUnavailable, Error: "boom"}, `unavailable: cannot read the project's checkouts: boom`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := deps()
			git := projecttest.NewGitStatuses(d.Bus)
			d.Git = git
			d.Project = projectAt{Projects: d.Project, id: "p-1", path: "/src/p-1"}
			git.Set("p-1", tc.st)
			m := manager(t, d)
			res := m.ReadArtifactResource(t.Context(), "worktree.list", `{"project":"p-1"}`)
			if got := told(res); got != tc.want {
				t.Errorf("got  %s\nwant %s", got, tc.want)
			}
			if res.Err == nil {
				if err := plugintest.CheckResult(pageapi.WorktreeList.Operation, res.Data, false); err != nil {
					t.Error(err)
				}
			}
		})
	}
}

// projectAt is Projects with one project at path, for the folder of one without Git.
type projectAt struct {
	pageop.Projects
	id, path string
}

func (p projectAt) Get(ctx context.Context, id string) (*v1.Project, error) {
	if id == p.id {
		return &v1.Project{Id: id, Path: p.path}, nil
	}
	return p.Projects.Get(ctx, id)
}

// told is what a page is told: the value, or the code and text of the failure.
func told(res plugin.ResourceSnapshot) string {
	if coded := (*pageapi.Error)(nil); errors.As(res.Err, &coded) {
		return string(coded.Code) + ": " + coded.Error()
	}
	if res.Err != nil {
		return string(plugin.ReadErrorCode(res.Err)) + ": " + res.Err.Error()
	}
	return string(res.Data)
}

func TestWorktreeListArguments(t *testing.T) {
	d := deps()
	git := projecttest.NewGitStatuses(d.Bus)
	d.Git = git
	git.Set("p-1", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{{Path: "/p", State: project.GitCurrent}}})
	m := manager(t, d)
	for args, want := range map[string]string{
		`{"project":"p-2"}`:                 `not-found: no project with the id "p-2"`,
		`{"project":"p","path":"/p"}`:       `invalid: invalid argument: worktree.list does not accept "path"`,
		`{"project":"p-1","worktree":"/x"}`: `not-found: the project has no checkout at "/x"`,
		`{"worktree":"/x"}`:                 `not-found: no project has a checkout at "/x"`,
	} {
		if got := told(m.ReadArtifactResource(t.Context(), "worktree.list", args)); got != want {
			t.Errorf("%s: %q, want %q", args, got, want)
		}
	}
}

// Every operation the store can report is one the declaration has.
func TestWorktreeListKnowsEveryOperation(t *testing.T) {
	for _, op := range []string{project.OpRebase, project.OpAm, project.OpMerge, project.OpCherryPick, project.OpRevert, project.OpBisect} {
		d := deps()
		git := projecttest.NewGitStatuses(d.Bus)
		d.Git = git
		git.Set("p", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{{Path: "/p", State: project.GitCurrent, Operation: op}}})
		m := manager(t, d)
		if res := m.ReadArtifactResource(t.Context(), "worktree.list", `{"project":"p"}`); !strings.Contains(string(res.Data), `"kind":"`+op+`"`) {
			t.Errorf("%s: %s", op, told(res))
		}
	}
}

// Only a change to the project is a reason to read, an equal value reaches no page, and after
// the last page has left nothing is read.
func TestWorktreeListIsReadAgain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		git := projecttest.NewGitStatuses(d.Bus)
		d.Git = git
		one := project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{{Path: "/p", Branch: "main", State: project.GitCurrent}}}
		git.Set("p", one)
		m := manager(t, d)
		ctx, leave := context.WithCancel(t.Context())
		ch, err := m.WatchData(ctx, plugin.DataCall{Resource: "worktree.list", Args: `{"project":"p"}`})
		if err != nil {
			t.Fatal(err)
		}
		want := func(when string, reads int, value string) {
			t.Helper()
			synctest.Wait()
			if got := git.Reads(); got != reads {
				t.Errorf("%s: %d reads, want %d", when, got, reads)
			}
			got := ""
			select {
			case res := <-ch:
				got = told(res)
			default:
			}
			if value == "" && got != "" || !strings.Contains(got, value) {
				t.Errorf("%s: the page got %q, want %q", when, got, value)
			}
		}
		want("at first", 1, `"branch":"main"`)
		git.Set("other", one)
		want("another project's change", 1, "")
		git.Set("p", one)
		want("an event without a change", 2, "")
		two := one
		two.Checkouts = []project.Checkout{{Path: "/p", Branch: "two", State: project.GitCurrent}}
		git.Set("p", two)
		want("a change", 3, `"branch":"two"`)
		git.Remove("p")
		want("removed", 4, "not-found: ")
		git.Set("p", one)
		want("added again", 5, `"branch":"main"`)
		time.Sleep(time.Hour)
		want("an hour without a change", 5, "")
		leave()
		synctest.Wait()
		git.Set("p", two)
		synctest.Wait()
		if got := git.Reads(); got != 5 {
			t.Errorf("without a page: %d reads, want 5", got)
		}
	})
}

// A page follows a real repository through the project store: an edit, a commit, a push by
// somebody else, a detached HEAD, a missing folder and no .git.
func TestWorktreeListFollowsARepository(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	repo, origin, other := filepath.Join(base, "repo"), filepath.Join(base, "origin.git"), filepath.Join(base, "other")
	git := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git(base, "init", "-q", "--bare", "-b", "main", origin)
	git(base, "clone", "-q", origin, repo)
	git(repo, "commit", "-q", "--allow-empty", "-m", "one")
	git(repo, "push", "-q", "-u", "origin", "HEAD:main")
	git(base, "clone", "-q", origin, other)

	d := deps()
	store, err := project.Start(t.Context(), project.Options{DB: dbtest.Open(t), Bus: d.Bus, WorktreeRoot: filepath.Join(base, "wt"),
		AllowedRoot: base, FetchInterval: -1, PollInterval: -1})
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	p, err := store.Register(t.Context(), repo)
	if err != nil {
		t.Fatal(err)
	}
	d.Git = store
	d.Project = api.NewProject(store, d.Bus)
	m := manager(t, d)
	ch, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "worktree.list", Args: `{"project":"` + p.ID + `"}`})
	if err != nil {
		t.Fatal(err)
	}
	until := func(what string, ok func(v pageapi.WorktreeListResult, failed string) bool) {
		t.Helper()
		// The store hears of it from the file system; the refresh only saves waiting for that.
		if err := store.Refresh(t.Context(), p.ID); err != nil {
			t.Fatal(err)
		}
		last := ""
		for {
			select {
			case res := <-ch:
				var v pageapi.WorktreeListResult
				failed := ""
				if last = told(res); res.Err != nil {
					failed = last
				} else if err := json.Unmarshal(res.Data, &v); err != nil {
					t.Fatal(err)
				}
				if ok(v, failed) {
					return
				}
			case <-time.After(10 * time.Second):
				t.Fatalf("%s: the page last got %s", what, last)
			}
		}
	}
	status := func(ok func(w pageapi.Worktree, s pageapi.WorktreeStatus) bool) func(pageapi.WorktreeListResult, string) bool {
		return func(v pageapi.WorktreeListResult, _ string) bool {
			return len(v.Items) == 1 && v.Items[0].Status != nil && v.Items[0].State == pageapi.WorktreeCurrent && ok(v.Items[0], *v.Items[0].Status)
		}
	}
	until("in sync", status(func(w pageapi.Worktree, s pageapi.WorktreeStatus) bool {
		return w.Path == repo && w.Main && w.Branch == "main" && s.Upstream != nil && *s.Upstream == pageapi.WorktreeUpstream{Name: "origin/main"}
	}))
	if err := os.WriteFile(filepath.Join(repo, "new.txt"), []byte("x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	until("an edit", status(func(_ pageapi.Worktree, s pageapi.WorktreeStatus) bool { return s.Untracked == 1 }))
	git(repo, "add", ".")
	git(repo, "commit", "-q", "-m", "two")
	git(other, "commit", "-q", "--allow-empty", "-m", "theirs")
	git(other, "push", "-q", "origin", "main")
	git(repo, "fetch", "-q")
	until("diverged", status(func(_ pageapi.Worktree, s pageapi.WorktreeStatus) bool {
		return s.Untracked == 0 && s.Upstream != nil && s.Upstream.Ahead == 1 && s.Upstream.Behind == 1
	}))
	git(repo, "switch", "-q", "--detach")
	until("detached", status(func(w pageapi.Worktree, s pageapi.WorktreeStatus) bool {
		return w.Branch == "" && len(w.Head) == 40 && s.Upstream == nil
	}))
	if err := os.Rename(repo, repo+"-away"); err != nil {
		t.Fatal(err)
	}
	until("without its folder", func(_ pageapi.WorktreeListResult, failed string) bool {
		return failed == "unavailable: cannot read the project's checkouts: its folder is not there: moved or deleted"
	})
	if err := os.Rename(repo+"-away", repo); err != nil {
		t.Fatal(err)
	}
	until("with it back", status(func(w pageapi.Worktree, _ pageapi.WorktreeStatus) bool { return w.Path == repo }))
	if err := os.RemoveAll(filepath.Join(repo, ".git")); err != nil {
		t.Fatal(err)
	}
	until("without .git", func(v pageapi.WorktreeListResult, _ string) bool {
		return len(v.Items) == 1 && v.Items[0].State == pageapi.WorktreeNotGit && v.Items[0].Path == repo
	})
}

// A checkout is kept current for as long as somebody watches it, and its project's list
// keeps none.
func TestWatchedCheckoutIsFollowed(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		git := projecttest.NewGitStatuses(d.Bus)
		d.Git = git
		git.Set("p", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{{Path: "/p", Branch: "main", State: project.GitCurrent}}})
		m := manager(t, d)
		watch := func(resource, args string) context.CancelFunc {
			ctx, leave := context.WithCancel(t.Context())
			if _, err := m.WatchData(ctx, plugin.DataCall{Resource: resource, Args: args}); err != nil {
				t.Fatal(err)
			}
			return leave
		}
		want := func(when string, n int) {
			t.Helper()
			time.Sleep(time.Minute)
			synctest.Wait()
			if got := git.Followed("p", "/p"); got != n {
				t.Errorf("%s: followed by %d, want %d", when, got, n)
			}
		}
		const checkout = `{"project":"p","worktree":"/p"}`
		list := watch("worktree.list", `{"project":"p"}`)
		defer list()
		want("the list", 0)
		one, other, files := watch("worktree.list", checkout), watch("worktree.list", checkout), watch("diff.get", checkout)
		want("all", 2)
		one()
		files()
		want("one left", 1)
		other()
		want("nobody", 0)
	})
}

// A page that shows what holds a checkout is told when a thread or a terminal starts or stops
// holding it, and the app does not look again when a thread works or is renamed, or a program
// writes its title.
func TestWorktreeListSaysWhatHoldsACheckout(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		git := projecttest.NewGitStatuses(d.Bus)
		d.Git = git
		git.Set("p", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{
			{Path: "/p", Main: true, State: project.GitCurrent},
			{Path: "/p/wt", Branch: "done", Managed: true, State: project.GitCurrent, Cleanup: project.CheckoutCleanup{Removable: true}},
		}})
		threads, terms := threadtest.New(d.Bus), terminaltest.New(d.Bus)
		d.Threads, d.Terminals = pageop.NewThreads(threads, pageop.ThreadMessages{}), terms
		var looks atomic.Int32
		d.CleanupHolds = func() func(string) (string, string) {
			looks.Add(1)
			snap, open := threads.Snapshot(), terms.List(context.Background())
			return func(path string) (string, string) {
				for _, s := range snap.Threads {
					if s.WorktreePath == path {
						return s.ID, ""
					}
				}
				for _, o := range open {
					if o.State != terminal.StateExited && o.Cwd == path {
						return "", o.ID
					}
				}
				return "", ""
			}
		}
		m := manager(t, d)
		ch, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "worktree.list", Args: `{"project":"p"}`, Select: []string{"items.path", "items.cleanup.heldBy"}})
		if err != nil {
			t.Fatal(err)
		}
		// held is what the page is told of /p/wt's hold, "" for none, or "-" for nothing told.
		want := func(when string, wantLooks int32, held string) {
			t.Helper()
			synctest.Wait()
			if got := looks.Load(); got != wantLooks {
				t.Errorf("%s: looked %d times, want %d", when, got, wantLooks)
			}
			select {
			case res := <-ch:
				got := told(res)
				if held == "" && strings.Contains(got, "heldBy") || held != "" && !strings.Contains(got, `"heldBy":`+held) {
					t.Errorf("%s: the page got %s, want heldBy %s", when, got, held)
				}
			default:
				if held != "-" {
					t.Errorf("%s: the page got nothing", when)
				}
			}
		}
		want("at first", 1, "")
		threads.Put(thread.Thread{ID: "s-0", Name: "main", WorktreePath: "/p"})
		want("a thread on the main checkout, which cleanup keeps anyway", 2, "-")
		if err := threads.Remove(t.Context(), "s-0"); err != nil {
			t.Fatal(err)
		}
		want("it went", 3, "-")
		threads.Put(thread.Thread{ID: "s-1", Name: "fix", WorktreePath: "/p/wt"})
		want("a thread on it", 4, `{"thread":"s-1"}`)
		threads.Put(thread.Thread{ID: "s-1", Name: "fix", WorktreePath: "/p/wt", Status: thread.StatusBusy})
		want("the thread works", 4, "-")
		threads.Put(thread.Thread{ID: "s-1", Name: "fix it", WorktreePath: "/p/wt", Status: thread.StatusBusy})
		want("the thread is renamed", 4, "-")
		threads.Put(thread.Thread{ID: "s-1", Name: "fix it", WorktreePath: "/elsewhere"})
		want("the thread left", 5, "")
		term, err := terms.Create(t.Context(), terminal.Spec{Argv: []string{"zsh"}, Cwd: "/p/wt"})
		if err != nil {
			t.Fatal(err)
		}
		want("a terminal in it", 6, `{"terminal":"`+term.ID+`"}`)
		if err := terms.SetTitle(term.ID, "vim"); err != nil {
			t.Fatal(err)
		}
		want("its program wrote a title", 6, "-")
		if err := terms.Exit(term.ID, 0); err != nil {
			t.Fatal(err)
		}
		want("the terminal exited", 7, "")
	})
}

// A worktree that would go, which an archive's undo keeps for a while, is not removable now,
// and says until when; a thread on it says that instead.
func TestWorktreeListSaysAnUndoKeepsIt(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		git := projecttest.NewGitStatuses(d.Bus)
		d.Git = git
		git.Set("p", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{
			{Path: "/p", Main: true, State: project.GitCurrent},
			{Path: "/p/kept", Branch: "done", Managed: true, State: project.GitCurrent, Cleanup: project.CheckoutCleanup{Removable: true, Reason: "branch is in origin/main"}},
			{Path: "/p/held", Branch: "done", Managed: true, State: project.GitCurrent, Cleanup: project.CheckoutCleanup{Removable: true}},
		}})
		const why = "kept until 3:27 PM, so the archive can be undone"
		d.CleanupKept = func() func(string) string {
			return func(path string) string {
				if path == "/p" {
					t.Error("asked of the main checkout, which cleanup keeps anyway")
				}
				if path == "/p/kept" || path == "/p/held" {
					return why
				}
				return ""
			}
		}
		d.CleanupHolds = func() func(string) (string, string) {
			return func(path string) (string, string) {
				if path == "/p/held" {
					return "s-1", ""
				}
				return "", ""
			}
		}
		m := manager(t, d)
		ch, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "worktree.list", Args: `{"project":"p"}`, Select: []string{"items.path", "items.cleanup"}})
		if err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		got := told(<-ch)
		if want := `{"path":"/p/kept","cleanup":{"removable":false,"reason":"` + why + `"}}`; !strings.Contains(got, want) {
			t.Errorf("the page got %s, want %s", got, want)
		}
		if want := `{"path":"/p/held","cleanup":{"removable":true,"heldBy":{"thread":"s-1"}}}`; !strings.Contains(got, want) {
			t.Errorf("the page got %s, want %s", got, want)
		}
	})
}
