package pageop_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/internal/store/workspace/workspacetest"
)

// watched follows one resource in a synctest bubble.
type watched struct {
	t    *testing.T
	next func() string
}

func watch(t *testing.T, d pageop.Deps, op, args string) watched {
	t.Helper()
	ch, err := manager(t, d).WatchData(t.Context(), plugin.DataCall{Resource: op, Args: args})
	if err != nil {
		t.Fatal(err)
	}
	return watched{t, func() string {
		synctest.Wait()
		select {
		case res := <-ch:
			return told(res)
		default:
			return ""
		}
	}}
}

// want fails unless the page was told value, "" for nothing.
func (w watched) want(when, value string) {
	w.t.Helper()
	if got := w.next(); got != value {
		w.t.Errorf("%s: the page got  %s\nwant %s", when, got, value)
	}
}

func TestProjectsAreWatched(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		store := projecttest.New(d.Bus)
		d.Project = api.NewProject(store, d.Bus)
		one := project.Project{
			ID: "p-1", Path: "/one", Name: "one", DefaultBranch: "main", GitHubSlug: "o/one", Git: true, RegisteredAt: time.Unix(60, 0),
			OriginPath: "o/one.git", IncludeIgnored: []string{"dist/"},
		}
		two := project.Project{ID: "p-2", Path: "/two", Name: "two", RegisteredAt: time.Unix(60, 0), Error: "project directory: gone"}
		store.Put(one)
		store.Put(two)
		const (
			first  = `"path":"/one","name":"one","defaultBranch":"main","repo":"o/one","remotes":[],"git":true,"registeredAt":"1970-01-01T00:01:00Z","originPath":"o/one.git","includeIgnored":["dist/"]}`
			second = `{"id":"p-2","path":"/two","name":"two","remotes":[],"registeredAt":"1970-01-01T00:01:00Z","error":"project directory: gone","includeIgnored":[]}`
		)
		list, get := watch(t, d, "project.list", `{}`), watch(t, d, "project.list", `{"project":"p-1"}`)
		list.want("at first", `{"items":[{"id":"p-1",`+first+`,`+second+`]}`)
		get.want("at first", `{"items":[{"id":"p-1",`+first+`]}`)

		store.UpdateWorktree(project.Worktree{ProjectID: "p-1", Path: "/one", Branch: "x"})
		list.want("a checkout changed", "")
		get.want("a checkout changed", "")

		two.Name = "deux"
		store.Put(two)
		list.want("a rename", `{"items":[`+strings.Replace(second, `"two"`, `"deux"`, 1)+`,{"id":"p-1",`+first+`]}`)
		get.want("another project's rename", "")

		if err := store.Unregister(t.Context(), "p-1"); err != nil {
			t.Fatal(err)
		}
		list.want("one removed", `{"items":[`+strings.Replace(second, `"two"`, `"deux"`, 1)+`]}`)
		if got := get.next(); !strings.HasPrefix(got, "not-found: ") {
			t.Errorf("removed: %s", got)
		}
		store.Put(one)
		get.want("added again", `{"items":[{"id":"p-1",`+first+`]}`)
	})
}

func TestWorkspacesAreWatched(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		store := workspacetest.New(d.Bus)
		d.Workspace, d.ReadWorkspaceFolders = api.NewWorkspace(store), store.EnsureDirs
		one := workspace.Workspace{
			ID: "w-1", Name: "one", Members: []string{"p-1"}, CreatedAt: time.Unix(60, 0), RootPath: "/root", RootMissing: true,
			DefaultPrimary: "workspace", ManagedDir: "/managed", Instructions: "/managed/CLAUDE.md", Skills: []string{"ship"},
		}
		store.Put(one)
		store.Put(workspace.Workspace{ID: "w-2", Name: "two", ManagedDir: "/m2"})
		const first = `{"id":"w-1","name":"one","projectIds":["p-1"],"rootPath":"/root","rootMissing":true,"createdAt":"1970-01-01T00:01:00Z",` +
			`"defaultPrimary":"workspace","managedDir":"/managed","instructions":"/managed/CLAUDE.md","skills":["ship"]}`
		list, get := watch(t, d, "workspace.list", `{}`), watch(t, d, "workspace.list", `{"workspace":"w-1"}`)
		list.want("at first", `{"items":[`+first+`,{"id":"w-2","name":"two","projectIds":[],"managedDir":"/m2","skills":[]}]}`)
		get.want("at first", `{"items":[`+first+`]}`)
		// The store does not follow the folders by itself, so a read looks at them.
		if calls := store.Calls(); !slices.Contains(calls, "EnsureDirs") || !slices.Contains(calls, "EnsureDirs w-1") {
			t.Errorf("the folders were not read: %q", calls)
		}

		store.Put(workspace.Workspace{ID: "w-2", Name: "zwei", ManagedDir: "/m2"})
		list.want("a rename", `{"items":[`+first+`,{"id":"w-2","name":"zwei","projectIds":[],"managedDir":"/m2","skills":[]}]}`)
		get.want("another one's rename", "")
		if err := store.Remove(t.Context(), "w-1"); err != nil {
			t.Fatal(err)
		}
		list.want("one removed", `{"items":[{"id":"w-2","name":"zwei","projectIds":[],"managedDir":"/m2","skills":[]}]}`)
		get.want("removed", `not-found: no workspace with the id "w-1"`)
	})
}

// runsOf is an action store with other runs.
type runsOf struct {
	action.Store
	runs *[]action.Run
}

func (s runsOf) Snapshot() *action.Snapshot { return &action.Snapshot{Runs: *s.runs} }

// A watch of one checkout reads for that one, and for the project's list, where it may go.
func TestOneWorktreeIsItsRow(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d, git := oneCheckout(t)
		var runs []action.Run
		d.Actions = runsOf{d.Actions, &runs}
		ran := func(r action.Run) {
			runs = append([]action.Run{r}, runs...)
			bus.Publish[action.Event](d.Bus, action.RunUpdated{Run: r})
		}
		status := func(staged int) {
			git.Set("p", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{
				{Path: "/p", State: project.GitCurrent, Staged: staged}, {Path: "/q", State: project.GitCurrent},
			}})
		}
		w := watch(t, d, "worktree.list", with(""))
		const row = `{"project":"p","path":"/p","main":false,"managed":false,"state":"current","status":{"staged":0,"modified":0,"untracked":0,"conflicted":0},"cleanup":{"removable":false}`
		const one = `{"items":[%]}`
		w.want("at first", strings.Replace(one, "%", row+`,"setup":[],"operations":[]}`, 1))
		reads := git.Reads()
		bus.Publish(d.Bus, project.GitStatusChanged{ProjectID: "p", Path: "/q"})
		ran(action.Run{ID: "r-0", ActionID: "a", ActionName: "Install", ProjectID: "p", Worktree: "/q", Trigger: action.TriggerWorktreeCreate, State: action.RunRunning})
		ran(action.Run{ID: "r-1", ActionID: "b", ActionName: "Test", ProjectID: "p", Worktree: "/p", Trigger: action.TriggerUser, State: action.RunRunning})
		w.want("elsewhere", "")
		if n := git.Reads() - reads; n != 0 {
			t.Errorf("changes elsewhere cost %d reads", n)
		}
		bus.Publish(d.Bus, project.GitStatusChanged{ProjectID: "p", Path: "/p"})
		w.want("checked again", "")

		setup := func(id, action2, thread string, state action.RunState, exit int) action.Run {
			return action.Run{ID: id, ActionID: action2, ActionName: action2, ThreadID: thread, ProjectID: "p", Worktree: "/p", Trigger: action.TriggerWorktreeCreate, State: state, ExitCode: exit}
		}
		ran(setup("r-2", "Old", "s-1", action.RunExited, 0))
		w.want("set up", strings.Replace(one, "%", row+`,"setup":[{"action":"Old","state":"done"}],"operations":[]}`, 1))
		ran(setup("r-3", "Install", "s-2", action.RunExited, 3))
		w.want("made again for another thread", strings.Replace(one, "%", row+`,"setup":[{"action":"Install","state":"failed","exitCode":3}],"operations":[]}`, 1))
		ran(setup("r-4", "Build", "s-2", action.RunRunning, 0))
		const full = row + `,"setup":[{"action":"Install","state":"failed","exitCode":3},{"action":"Build","state":"running"}],"operations":[]}`
		w.want("and the next", strings.Replace(one, "%", full, 1))
		res := manager(t, d).ReadArtifactResource(t.Context(), "worktree.list", `{"project":"p"}`)
		if got := told(res); got != `{"items":[`+full+`]}` {
			t.Errorf("the project's list has another row: %s", got)
		}

		status(1)
		w.want("a change", strings.Replace(one, "%", strings.Replace(full, `"staged":0`, `"staged":1`, 1), 1))
		git.Set("p", project.GitStatus{State: project.GitNone})
		w.want("without .git", `not-found: the project has no checkout at "/p"`)
		git.Remove("p")
		w.want("without the project", `not-found: no project with the id "p"`)
	})
}

// Listing the refs is a git command, so a watch does it only when one moved, however often
// the store looks.
func TestGitBranchListIsReadWhenOneMoved(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d, git := oneCheckout(t)
		lists, branch := 0, "a"
		git.OnListRefs = func(context.Context, string) (project.Refs, error) {
			lists++
			return project.Refs{Local: []string{branch}, LocalAt: []time.Time{{}}, DefaultBranch: "a"}, nil
		}
		git.SetRefsRevision("p", "1")
		w := watch(t, d, "git.branch.list", `{"project":"p"}`)
		const of = `{"defaultBranch":"a","items":[{"name":"%","remote":false}],"more":false,"total":1}`
		w.want("at first", strings.Replace(of, "%", "a", 1))
		for range 5 {
			git.SetRefsRevision("p", "1") // a fetch that brought nothing
			git.SetRevision("p", "/p", "x")
			bus.Publish(d.Bus, project.GitStatusChanged{ProjectID: "p", Path: "/p"})
			git.SetRefsRevision("q", "2")
			w.want("nothing moved", "")
		}
		if lists != 1 {
			t.Errorf("the refs were listed %d times, want once", lists)
		}
		branch = "b"
		git.SetRefsRevision("p", "2")
		w.want("one moved", strings.Replace(of, "%", "b", 1))
		git.Remove("p")
		w.want("the project went", `not-found: no project with the id "p"`)
	})
}

// diff.get says why it cannot compare a checkout whose status was never read.
func TestDiffGetOfACheckoutThatCannotBeRead(t *testing.T) {
	d, git := oneCheckout(t)
	git.Set("p", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{
		{Path: "/p", State: project.GitStale, Error: "git status: exit 128", ReadAt: time.Unix(60, 0)},
	}})
	d.Git = neverRead{git}
	if got, want := told(manager(t, d).ReadArtifactResource(t.Context(), "diff.get", with(""))), "unavailable: the checkout's status could not be read: git status: exit 128"; got != want {
		t.Errorf("never read: %q, want %q", got, want)
	}
}

type neverRead struct{ *projecttest.GitStatuses }

func (neverRead) CheckoutRevision(context.Context, string, string) (string, error) {
	return "", project.ErrStatusUnread
}

// newProjects answers what the app's dialogs ask before there is a project.
type newProjects struct {
	pageop.Projects
}

func (newProjects) InspectFolder(_ context.Context, q *connect.Request[v1.InspectFolderRequest]) (*connect.Response[v1.InspectFolderResponse], error) {
	if q.Msg.GetPath() != "~/code" {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("not under home"))
	}
	return connect.NewResponse(&v1.InspectFolderResponse{Path: "/h/code", ChildRepos: []*v1.ChildRepo{{Path: "/h/code/a", Name: "a"}}}), nil
}

func (newProjects) ListPublishOwners(_ context.Context, q *connect.Request[v1.ListPublishOwnersRequest]) (*connect.Response[v1.ListPublishOwnersResponse], error) {
	open, private := v1.RepositoryVisibility_REPOSITORY_VISIBILITY_PUBLIC, v1.RepositoryVisibility_REPOSITORY_VISIBILITY_PRIVATE
	fetched := time.Unix(1200, 0)
	if q.Msg.GetAllowStale() {
		fetched = time.Unix(60, 0)
	}
	return connect.NewResponse(&v1.ListPublishOwnersResponse{Stale: q.Msg.GetAllowStale(), FetchedAt: timestamppb.New(fetched), Owners: []*v1.PublishOwner{
		{Login: "ann", Kind: v1.PublishOwnerKind_PUBLISH_OWNER_KIND_USER, Allowed: []v1.RepositoryVisibility{open, private}, Known: true},
		{Login: "org", Kind: v1.PublishOwnerKind_PUBLISH_OWNER_KIND_ORGANIZATION, Allowed: []v1.RepositoryVisibility{v1.RepositoryVisibility_REPOSITORY_VISIBILITY_INTERNAL}},
	}}), nil
}

// CleanupWorktrees is the store's dry run, the only one that a read may ask for.
func (newProjects) CleanupWorktrees(_ context.Context, q *connect.Request[v1.CleanupWorktreesRequest]) (*connect.Response[v1.CleanupWorktreesResponse], error) {
	if !q.Msg.GetDryRun() || q.Msg.GetProject() != "p1" {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("no such dry run"))
	}
	return connect.NewResponse(&v1.CleanupWorktreesResponse{ProjectId: "p1", Removed: []*v1.RemovedWorktree{{
		Worktree: &v1.Worktree{Path: "/h/p1-wt", Branch: "cf/a", Status: &v1.GitStatus{BaseRef: "origin/main"}},
		Kind:     v1.CleanupKind_CLEANUP_KIND_MERGED, Reason: "merged into origin/main",
	}}}), nil
}

func TestReadsBeforeThereIsAProject(t *testing.T) {
	d := deps()
	d.Project = newProjects{}
	m := manager(t, d)
	const owners = `{"items":[{"login":"ann","kind":"user","allowed":["public","private"],"known":true},{"login":"org","kind":"organization","allowed":["internal"],"known":false}],"fetchedAt":`
	for _, tc := range []struct{ op, args, want string }{
		{"project.inspect", `{"path":"~/code"}`, `{"path":"/h/code","git":false,"childRepos":[{"path":"/h/code/a","name":"a"}]}`},
		{"project.inspect", `{"path":"/etc"}`, `invalid: `},
		{"project.publish-owners", `{}`, owners + `"1970-01-01T00:20:00Z"}`},
		{"project.publish-owners", `{"allowStale":true}`, owners + `"1970-01-01T00:01:00Z"}`},
		{"worktree.cleanable", `{"project":"p1"}`, `{"projectId":"p1","items":[{"path":"/h/p1-wt","branch":"cf/a","base":"origin/main","kind":"merged","reason":"merged into origin/main"}]}`},
		{"worktree.cleanable", `{}`, `invalid: `},
	} {
		res := m.ReadArtifactResource(t.Context(), tc.op, tc.args)
		if got := told(res); got != tc.want && (res.Err == nil || !strings.HasPrefix(got, tc.want)) {
			t.Errorf("%s %s: %s\nwant %s", tc.op, tc.args, got, tc.want)
		}
	}
}
