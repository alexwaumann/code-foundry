package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"connectrpc.com/connect"
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/sidebar"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/composer"
	"github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"google.golang.org/protobuf/proto"
)

// A trusted HTML page can do no more than a thread could with the CLI, and is asked no less
// (docs/PLUGIN-ACTIONS.md, "What asks first"). Each action that a page can call is called with
// the same arguments by a sandboxed thread, with its --yes, and by a page, with its yes: what the
// thread may not do, the page may not either, and what waits for the user's yes in the thread's
// card asks the page in the app's dialog. The page is that thread's, in either of its modes, or
// no thread's, which is held to a thread in the mode a new one gets. Every such action has a
// call in pageCalls, so that a new one is held to it too, and a call that both refuse shows
// nothing: it fails, unless the action is in refusedByRule, or the gap is named in notCompared.
// What a plugin's view may do and a thread may not is a rule of moreForAView, held there.
func TestAPageIsNoMoreThanAThread(t *testing.T) {
	cases := []struct {
		name string
		// mode is the thread s-1's.
		mode v1.PermissionMode
		// thread is the page's, "" for none.
		thread string
	}{
		{name: "the page of a supervised thread", mode: v1.PermissionMode_PERMISSION_MODE_SUPERVISED, thread: "s-1"},
		{name: "the page of a thread in auto", mode: v1.PermissionMode_PERMISSION_MODE_AUTO, thread: "s-1"},
		{name: "a page of no thread", mode: v1.PermissionMode_PERMISSION_MODE_UNSPECIFIED},
	}
	reg := pageCallRegistry(t, &userQueue{}, 0, "")
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			for _, op := range pageapi.Operations() {
				if !plugin.ArtifactAction(op.Name) {
					continue
				}
				if _, ok := reg.Get(op.Name); !ok {
					continue // the page's own, which no command does (plugin.menu.run)
				}
				args, ok := pageCalls[op.Name]
				if !ok {
					t.Errorf("%s: a page can call it; add a call of it to pageCalls", op.Name)
					continue
				}
				t.Run(op.Name, func(t *testing.T) {
					thread := pageCallOutcome(t, c.mode, byThread("s-1"), op.Name, args, command.Yes("thread"))
					pageCtx := command.Context{Window: true, Origin: command.OriginPage, ActiveThreadID: c.thread}
					page := pageCallOutcome(t, c.mode, pageCtx, op.Name, args, command.Yes("page"))
					var bad *command.ArgError
					if errors.As(thread.err, &bad) {
						t.Fatalf("pageCalls: the call is wrong: %v", thread.err)
					}
					if why, ok := notCompared[op.Name]; ok {
						t.Skipf("not compared: %s", why)
					}
					if thread.rank == 0 && page.rank == 0 {
						if _, ok := refusedByRule[op.Name]; !ok {
							t.Errorf("both refuse it, so the call shows nothing: give pageCallRegistry what it needs (a page %s, a thread %s)", page, thread)
						}
						return
					}
					if why, ok := refusedByRule[op.Name]; ok {
						t.Errorf("refusedByRule says %q, but a thread %s and a page %s", why, thread, page)
					}
					if page.rank > thread.rank {
						t.Errorf("a page %s, where a sandboxed thread %s", page, thread)
					}
				})
			}
		})
	}
	for name := range pageCalls {
		if !plugin.ArtifactAction(name) {
			t.Errorf("pageCalls: no page can call %s", name)
		}
	}
	viewsDoMore(t)
}

// moreForAView are the calls that a plugin's view of a File tab makes, of that tab's file (the
// path among the arguments), and that a thread may not, each with the rule that lets the view. A
// thread, an HTML page, a view of another file and a view of none are refused each, and the view
// does it unasked.
var moreForAView = []struct {
	name string
	args map[string]string
	rule string
}{
	{"file.edit", map[string]string{"path": actFeat + "/b.txt", "text": "typed"}, usersText},
	{"file.discard", map[string]string{"path": pageFile}, usersText},
	{"file.write", map[string]string{"path": pageFile}, usersText}, // without text: the save
}

// usersText is the rule of what the user typed in a File tab and did not save.
const usersText = "it is the user's, typed in the editor of the tab, and often a secret: the tab's view holds it, " +
	"for the tab's file alone (commands_file_unsaved.go)"

// pageFile is a.txt in s-1's worktree, which the user typed in (heldText).
const pageFile = actFeat + "/a.txt"

// viewsDoMore holds what a view may do and a thread may not to moreForAView: every action that
// needs a view's File tab is a rule of it. The thread is in auto, the most that it is let do.
func viewsDoMore(t *testing.T) {
	t.Helper()
	ruled := map[string]bool{}
	for _, c := range moreForAView {
		ruled[c.name] = true
	}
	for _, op := range pageapi.Operations() {
		if op.Needs == pageapi.OwnFile && op.Kind != pageapi.Read && !ruled[op.Name] {
			t.Errorf("%s: a plugin's view of a File tab can call it and a thread cannot; add it to moreForAView with its rule", op.Name)
		}
	}
	for _, c := range moreForAView {
		t.Run("a view's "+c.name, func(t *testing.T) {
			if c.rule == "" {
				t.Fatal("moreForAView: it has no rule")
			}
			view := command.Context{Origin: command.OriginPlugin, ViewFile: c.args["path"]}
			auto := v1.PermissionMode_PERMISSION_MODE_AUTO
			if got := pageCallOutcome(t, auto, view, c.name, c.args, command.Yes("view")); got.rank != 2 {
				t.Errorf("the view of the file %s", got)
			}
			for who, ctx := range map[string]command.Context{
				"a thread in auto":       byThread("s-1"),
				"an HTML page":           {Window: true, Origin: command.OriginPage},
				"a view of another file": {Origin: command.OriginPlugin, ViewFile: actFeat + "/c.txt"},
				"a view of no file":      {Origin: command.OriginPlugin},
			} {
				if got := pageCallOutcome(t, auto, ctx, c.name, c.args, command.Yes("x")); got.rank != 0 {
					t.Errorf("%s %s", who, got)
				}
			}
		})
	}
}

// refusedByRule are the actions that a thread may never do, with the rule: refused to both, the
// call holds the page to the thread all the same. None is, today.
var refusedByRule = map[string]string{
	// A page's question does nothing: what it does after a button asks what it asks.
	"dialog.show": "a thread asks the user in its conversation, and a page only from the user's click in it (dialog_show.go)",
}

// notCompared are the actions that the test does not compare, with why: a gap to close, kept in
// sight here. None is, today: pageCallRegistry has what every call needs.
var notCompared = map[string]string{}

// outcome is what came of a call, ranked by how much it did unasked.
type outcome struct {
	rank int // 0 refused, 1 waits for the user's yes, 2 done
	err  error
}

func (o outcome) String() string {
	switch o.rank {
	case 0:
		return "is refused (" + o.err.Error() + ")"
	case 1:
		return "is asked first"
	}
	return "does it unasked"
}

func pageCallOutcome(t *testing.T, mode v1.PermissionMode, ctx command.Context, name string, args map[string]string, opts ...command.InvokeOption) outcome {
	t.Helper()
	q := &userQueue{}
	_, err := pageCallRegistry(t, q, mode, name).Invoke(t.Context(), ctx, name, args, opts...)
	switch {
	case asked(err) != nil, err == nil && q.take() != nil:
		return outcome{rank: 1}
	case err != nil:
		return outcome{err: err}
	}
	return outcome{rank: 2}
}

// pageCallRegistry has every command, with the fakes that pageCalls name: projects r1 and r2, and
// r3 without git; thread s-1, in mode, and s-2, which s-1 started; a terminal t-1 of s-1; action
// a1 of r1 and its run ar-1; artifact a-1 of s-2; workspace w-1; pull request o/r#1; file a.txt in
// s-1's worktree.
func pageCallRegistry(t *testing.T, q *userQueue, mode v1.PermissionMode, op string) *command.Registry {
	t.Helper()
	reg := newRegistry()
	// s-2 is supervised, so that putting it in auto is looser than s-1's own then, and both are
	// idle at their prompts.
	supervised, idle := v1.PermissionMode_PERMISSION_MODE_SUPERVISED, v1.ThreadStatus_THREAD_STATUS_IDLE
	s1 := &v1.Thread{Id: "s-1", ProjectId: "r1", WorktreePath: actFeat, PermissionMode: mode, Status: idle, StatusReason: "at prompt"}
	threads := pageThreads{&commandtest.Thread{Current: s1, Others: []*v1.Thread{
		s1, {Id: "s-2", ProjectId: "r1", WorktreePath: actFeat, CreatedBy: "s-1", PermissionMode: supervised, Status: idle, StatusReason: "at prompt"},
	}}}
	// A second space, Two, to move a thread to.
	spaces := layouttest.New(nil)
	// In Main, s-1's tab t-n1 with its terminal t-1 (t-n2) beside it in p-n1, and s-2's (t-n4) in a
	// pane p-n2 on the right. The user closed a tab of another terminal, which tab.reopen brings back.
	for _, op := range []core.Op{
		&core.NewSpace{Name: "Two"},
		&core.OpenThread{Thread: "s-1"},
		&core.AddTab{Tab: &core.Tab{Kind: "terminal", Thread: "s-1", Params: map[string]string{core.TerminalParam: "t-1"}}},
		&core.AddTab{Tab: &core.Tab{Kind: "terminal", Thread: "s-1", Params: map[string]string{core.TerminalParam: "t-2"}}},
		&core.CloseTab{Tab: "t-n3", Record: true},
		&core.OpenThread{Thread: "s-2", Edge: core.Right},
	} {
		if _, err := spaces.Apply(t.Context(), op, layout.ApplyOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	app := proto.CloneOf(actionProjects[0])
	app.GithubSlug = "o/r"
	projects := &commandtest.Project{Projects: []*v1.Project{app, actionProjects[1],
		{Id: "r3", Name: "notes", Path: pageNotes, Worktrees: []*v1.Worktree{{ProjectId: "r3", Path: pageNotes}}}}}
	page := actFeat + "/notes.html"
	deps := all.Deps{
		Emitter:  &commandtest.Emitter{Delivered: 1, OpenWindows: 1},
		Terminal: &commandtest.Terminal{Terminals: []*v1.Terminal{{Id: "t-1", Cwd: actFeat}}},
		Project:  projects, Thread: threads, Attach: threads.Thread,
		NotGit: func(c command.Context) bool { return c.ActiveProjectID == "r3" || c.ActiveWorktreePath == pageNotes },
		Action: &commandtest.Action{
			Actions: []*v1.Action{{Id: "a1", ProjectId: "r1", Name: "test", Command: "make test"}},
			Runs:    []*v1.ActionRun{{Id: "ar-1", ActionId: "a1", ProjectId: "r1", WorktreePath: actFeat, ThreadId: "s-1"}},
		},
		// r1 is o/r on GitHub, for pr.create.
		GitOps: command.GitOpsDeps{Backend: &commandtest.GitOps{}, GitHubSlug: func(c command.Context) string {
			if c.ActiveProjectID == "r3" || c.ActiveWorktreePath == pageNotes {
				return ""
			}
			return "o/r"
		}},
		Gh: &commandtest.Gh{}, PullRequests: &commandtest.PullRequestChecks{Res: &command.GetPullRequestResult{PullRequest: &v1.PullRequest{Number: 1}}},
		Layout: spaces, Sidebar: pageSidebar{}, PluginSurface: pageTabs{},
		NewProjects: command.NewProjectDeps{Backend: &commandtest.NewProjects{},
			Deletable: func(c command.Context) bool { return c.ActiveProjectID == "r2" }},
		Workspace:  &pageWorkspaces{},
		Undos:      pageUndos{},
		Files:      &commandtest.Files{Files: []string{actFeat + "/a.txt", page}},
		FileWrites: pageWrites{},
		Unsaved:    heldText(t),
		FileDiffs:  &commandtest.FileDiffs{},
		Artifacts: &commandtest.Artifacts{Recs: []*artifact.Artifact{{ID: "a-1", Kind: artifact.Page, Files: []string{page},
			Links: []artifact.Link{{ThreadID: "s-2", Source: artifact.Attached}}, ProjectIDs: []string{"r1"}}}},
		Composer: composer.New(),
	}
	pageAppDeps(t, &deps, op)
	if err := all.Register(reg, deps); err != nil {
		t.Fatal(err)
	}
	reg.SetUserQueue(q)
	return reg
}

// pageSidebar goes to s-2, as a window's sidebar would after s-1.
type pageSidebar struct{}

func (pageSidebar) Next(_ string, _ sidebar.Among, _ bool, _ func() (sidebar.Where, error), move func(sidebar.Go) error) (sidebar.Go, error) {
	g := sidebar.Go{Thread: "s-2"}
	return g, move(g)
}

// pageNotes is project r3's folder, which is not a git repository.
const pageNotes = "/cf-test/src/notes"

// pageWorkspaces is a workspace store with w-1 of r1 and r2, which does what it is asked.
type pageWorkspaces struct{ command.WorkspaceBackend }

func (pageWorkspaces) w() *v1.Workspace {
	return &v1.Workspace{Id: "w-1", Name: "Both", Members: []string{"r1", "r2"}}
}

func (w pageWorkspaces) List(context.Context) ([]*v1.Workspace, error) {
	return []*v1.Workspace{w.w()}, nil
}

func (w pageWorkspaces) Create(context.Context, command.CreateWorkspaceParams) (*v1.Workspace, error) {
	return w.w(), nil
}

func (w pageWorkspaces) Edit(context.Context, string, command.EditWorkspaceParams) (*v1.Workspace, error) {
	return w.w(), nil
}

func (pageWorkspaces) Remove(context.Context, string) error { return nil }

func (pageWorkspaces) Stands(workspace.Change) (undo.Where, string) { return undo.AsLeft, "" }

// pageUndos has s-1's undo u-000000000001 of taking r1 out of w-1, which it may use as often as
// it likes, and records nothing.
type pageUndos struct{}

func (pageUndos) rec() undo.Undo {
	data, _ := json.Marshal(workspace.Change{Workspace: "w-1", Field: workspace.FieldMember, Project: "r1", Before: workspace.In, After: workspace.Out})
	return undo.Undo{ID: "u-000000000001", Command: "workspace.edit", Principal: undo.ThreadPrincipal("s-1"), Class: undo.Exact, Label: "Removed app from “Both”",
		Parts: []undo.Part{{ID: "r1", Data: data}}, State: undo.Live}
}

func (u pageUndos) Get(_ context.Context, id, by string) (undo.Undo, error) {
	if r := u.rec(); id == r.ID && undo.May(by, r.Principal) {
		return r, nil
	}
	return undo.Undo{}, undo.ErrNotFound
}

func (u pageUndos) Take(ctx context.Context, id, by string) (undo.Undo, error) {
	return u.Get(ctx, id, by)
}
func (pageUndos) List(context.Context, string) ([]undo.Undo, error) { return nil, nil }
func (pageUndos) End(context.Context, string, []undo.Part) error    { return nil }
func (pageUndos) Recorder(undo.Plan) *undo.Recorder                 { return nil }

// pageThreads is commandtest.Thread with the rest of a conversation: s-2 waits for its
// permission request r-1, and every call does what it is asked.
type pageThreads struct{ *commandtest.Thread }

func (pageThreads) item() *v1.ThreadItem { return &v1.ThreadItem{Id: "i-1"} }

func (t pageThreads) Compact(context.Context, string) (*v1.ThreadItem, error) { return t.item(), nil }

func (t pageThreads) Respond(context.Context, command.RespondThreadParams) (*v1.ThreadItem, error) {
	return t.item(), nil
}

func (pageThreads) Wait(_ context.Context, p command.WaitThreadParams) (*command.WaitThreadResult, error) {
	return &command.WaitThreadResult{Thread: &v1.Thread{Id: p.ID}}, nil
}

func (pageThreads) Interrupt(context.Context, string, string) error { return nil }

func (t pageThreads) SetPermissionMode(_ context.Context, id string, mode v1.PermissionMode) (*v1.Thread, error) {
	return &v1.Thread{Id: id, PermissionMode: mode}, nil
}

func (t pageThreads) CancelMessage(context.Context, string, string) (*v1.ThreadItem, error) {
	return t.item(), nil
}

func (pageThreads) ListItems(context.Context, *connect.Request[v1.ListThreadItemsRequest]) (*connect.Response[v1.ListThreadItemsResponse], error) {
	return connect.NewResponse(&v1.ListThreadItemsResponse{Snapshot: &v1.ThreadItemsSnapshot{
		Pending: []*v1.ThreadPendingRequest{{RequestId: "r-1", ItemId: "i-1"}},
	}}), nil
}

// heldText holds what the user typed in a.txt, over the version that pageWrites finds.
func heldText(t *testing.T) *unsaved.Store {
	t.Helper()
	held := unsaved.New(bus.New())
	if _, err := held.Edit(pageFile, pageFile, "typed before", ""); err != nil {
		t.Fatal(err)
	}
	return held
}

// pageWrites writes every file, as it was.
type pageWrites struct{}

func (pageWrites) WriteAnywhere(_ context.Context, w command.FileWrite) (command.FileWriteOutcome, error) {
	return command.FileWriteOutcome{Path: w.Path, Etag: "e2"}, nil
}

func (pageWrites) LookAnywhere(_ context.Context, path string) (command.FileWriteOutcome, error) {
	return command.FileWriteOutcome{Path: path, Etag: "e1"}, nil
}

// pageCalls are a call of each action that a page can call, in the command's words.
var pageCalls = map[string]map[string]string{
	"dialog.show":                 {"title": "Save the notes?", "buttons": `[{"id":"save","label":"Save"}]`},
	"dictation.model.download":    {},
	"dictation.model.remove":      {},
	"dictation.vocabulary.add":    {"term": "Kowalczyk"},
	"dictation.vocabulary.remove": {"term": "Kowalczyk"},
	"mcp.open":                    {"thread": "s-1"},
	"mcp.reconnect":               {"thread": "s-1", "server": "github"},
	"memory.add":                  {"text": "Always open PRs as drafts"},
	"memory.remove":               {"entry": "1"},
	"notification.dismiss":        {"notification": pageNotification},
	"notification.post":           {"title": "Hello"},
	"notification.snooze":         {"notification": pageNotification, "until": "1h"},
	"notification.withdraw":       {"key": "k"},
	"search.promote":              {"search": "q-1"},
	"search.remove":               {"search": "q-1"},
	"search.start":                {"question": "where is the retry", "wait": "false"},
	"search.stop":                 {"search": "q-1"},
	"settings.open":               {"page": "general", "focus": "true"},
	"settings.reset":              {"key": "appearance.font_size"},
	"settings.set":                {"key": "appearance.font_size", "value": "15"},
	"skill.enable":                {"skill": "pdf"},
	"skill.install":               {"skill": "pdf"},
	"skill.setup":                 {"skill": "pdf"},
	"skill.uninstall":             {"skill": "pdf"},
	"skill.update":                {"skill": "pdf"},
	"theme.delete":                {"theme": "mine"},
	"theme.open":                  {},
	"theme.restore":               {"theme": "mine"}, // version: init
	"theme.save":                  {},                // data: init
	"theme.set":                   {"theme": "nord"},
	"action.add":                  {"project": "r1", "name": "lint", "command": "make lint"},
	"action.edit":                 {"project": "r1", "action": "a1", "command": "make test -v"},
	"action.remove":               {"project": "r1", "action": "a1"},
	"action.run":                  {"action": "a1", "worktree": actFeat, "mode": "background"},
	"action.stop":                 {"run": "ar-1"},
	"artifact.delete":             {"artifact": "a-1"},
	"artifact.edit":               {"artifact": "a-1", "title": "Notes"},
	"artifact.open":               {"artifact": "a-1"},
	"artifact.save":               {"artifact": "a-1"},
	"composer.open":               {"project": "r1", "text": "look"},
	"composer.stage":              {"thread": "s-2", "text": "look"},
	"diff.open":                   {"worktree": actFeat},
	"file.open":                   {"path": actFeat + "/a.txt"},
	"file.open-in":                {"path": actFeat + "/a.txt", "base": actFeat},
	"file.goto":                   {"query": "a.txt"},
	"file.write":                  {"path": actFeat + "/a.txt", "text": "one"},
	"git.branch.delete":           {"project": "r1", "branch": "old", "force": "true"},
	"git.branch.restore":          {"project": "r1", "branch": "old", "commit": "0123456789abcdef0123456789abcdef01234567"},
	"git.fetch":                   {"project": "r1"},
	"git.init":                    {"project": "r3"},
	"git.pull":                    {"worktree": actFeat},
	"git.push":                    {"worktree": actFeat},
	"pr.auto-merge":               {"repo": "o/r", "number": "1", "method": "squash"},
	"pr.checkbox":                 {"repo": "o/r", "number": "1", "index": "0", "checked": "true"},
	"pr.close":                    {"repo": "o/r", "number": "1"},
	"pr.comment":                  {"repo": "o/r", "number": "1", "body": "ok"},
	"pr.create":                   {"worktree": actFeat, "title": "Side"},
	"pr.dashboard.open":           {},
	"pr.draft":                    {"repo": "o/r", "number": "1"},
	"pr.merge":                    {"repo": "o/r", "number": "1", "method": "squash", "head": "0123456789abcdef0123456789abcdef01234567"},
	"help.open":                   {"page": "shortcuts", "focus": "true"},
	"pane.close":                  {"pane": "p-n2"},
	"pane.collapse":               {"pane": "p-n2", "on": "true"},
	"pane.focus":                  {"pane": "p-n2", "focus": "true"},
	"pane.fullscreen":             {"pane": "p-n2", "on": "true", "focus": "true"},
	"pane.move":                   {"pane": "p-n2", "direction": "left"},
	"pane.resize":                 {"pane": "p-n1", "size": "0.6"},
	"pr.goto":                     {},
	"pr.open":                     {"repo": "o/r", "number": "1"},
	"pr.request-review":           {"repo": "o/r", "number": "1", "login": "someone"},
	"pr.revert":                   {"repo": "o/r", "number": "1"},
	"pr.review":                   {"repo": "o/r", "number": "1", "verdict": "comment", "body": "ok", "head": "0123456789abcdef0123456789abcdef01234567"},
	"pr.task":                     {"repo": "o/r", "number": "1", "kind": "explain"},
	"plugin.open":                 {"plugin": "demo", "view": "main"},
	"project.add":                 {"path": "/cf-test/src/other"},
	"project.delete":              {"project": "r2"},
	"project.edit":                {"project": "r1", "include-ignored": ".env"},
	"project.new":                 {"name": "fresh"},
	"project.open":                {"project": "r1"},
	"project.publish":             {"project": "r2", "owner": "o", "name": "lib", "visibility": "private"},
	"project.remove":              {"project": "r2"},
	"project.rename":              {"project": "r1", "name": "App"},
	"space.focus":                 {"space": "Two", "focus": "true"},
	"space.move":                  {"space": "Two", "index": "1"},
	"space.new":                   {"name": "Three"},
	"space.remove":                {"space": "Two"},
	"space.rename":                {"space": "Two", "name": "Second"},
	"tab.close":                   {"tab": "t-n2"},
	"tab.focus":                   {"tab": "t-n2", "focus": "true"},
	"tab.move":                    {"tab": "t-n2", "pane": "p-n2"},
	"tab.rename":                  {"tab": "t-n2", "name": "Logs"},
	"tab.reopen":                  {"space": "sp-main"},
	"terminal.new":                {"cwd": actFeat, "run": "make release"},
	"terminal.open":               {"terminal": "t-1"},
	"thread.archive":              {"thread": "s-2"},
	"thread.artifact.link":        {"thread": "s-2", "artifact": "a-1"},
	"thread.open":                 {"thread": "s-2"},
	"thread.pin":                  {"thread": "s-2"},
	"thread.pr.link":              {"thread": "s-2", "repo": "o/r", "number": "1"},
	"thread.rename":               {"thread": "s-2", "name": "Two"},
	"usage.open":                  {"focus": "true"},
	"thread.ask":                  {"thread": "s-2", "question": "Which?", "assuming": "Red"},
	"thread.compact":              {"thread": "s-2"},
	"thread.edit":                 {"thread": "s-2", "permission": "auto"},
	"thread.fork":                 {"thread": "s-2", "name": "Fork"},
	"thread.goto":                 {"query": "two"},
	"thread.interrupt":            {"thread": "s-2"},
	"thread.message.cancel":       {"thread": "s-2", "message": "m-1"},
	"thread.move":                 {"thread": "s-2", "project": "r2"},
	"thread.new":                  {"project": "r1", "prompt": "Hello", "permission": "auto"},
	"thread.next":                 {"focus": "true"},
	"thread.pass-up":              {"thread": "s-2"},
	"thread.project.add":          {"thread": "s-2", "project": "r2"},
	"thread.project.remove":       {"thread": "s-2", "project": "r2"},
	"thread.remove":               {"thread": "s-2"},
	"thread.report":               {"thread": "s-2", "status": "done", "summary": "ok"},
	"thread.respond":              {"thread": "s-2", "decision": "allow"},
	"thread.restart":              {"thread": "s-2"},
	"thread.send":                 {"thread": "s-2", "text": "Go on"},
	"thread.shell.stop":           {"thread": "s-2", "task": "b-1"},
	"thread.snooze":               {"thread": "s-2", "at": "2099-01-01T00:00:00Z"},
	"thread.space.move":           {"thread": "s-2", "space": "Two"},
	"thread.subscribe":            {"thread": "s-2", "at": "2099-01-01T00:00:00Z"},
	"thread.unread":               {"thread": "s-2"},
	"thread.unsubscribe":          {"thread": "s-2", "all": "true"},
	"thread.visual.add":           {"thread": "s-2", "html": "<b>hi</b>"},
	"url.open":                    {"url": "https://example.com"},
	"workspace.edit":              {"workspace": "w-1", "remove-project": "r1"},
	"workspace.instructions.edit": {"workspace": "w-1"},
	"undo.run":                    {"undo": "u-000000000001"},
	"workspace.new":               {"name": "Both", "projects": "r1\nr2"},
	"workspace.open":              {"workspace": "w-1"},
	"workspace.remove":            {"workspace": "w-1"},
	"workspace.rename":            {"workspace": "w-1", "name": "All"},
	"worktree.cleanup":            {"project": "r1"},
	"worktree.delete":             {"worktree": actFeat, "force": "true"},
	"worktree.new":                {"project": "r1", "branch": "side"},
}

// pageTabs opens any plugin's view, for plugin.open.
type pageTabs struct{}

func (pageTabs) GetSurface(context.Context, command.GetSurfaceParams) (*command.GetSurfaceResult, error) {
	return nil, errors.New("no surfaces here")
}

func (pageTabs) Act(context.Context, *connect.Request[v1.SurfaceActRequest]) (*connect.Response[v1.SurfaceActResponse], error) {
	return nil, errors.New("no surfaces here")
}

func (pageTabs) OpenPluginTab(_ context.Context, ref *v1.SurfaceRef, _ command.PluginPlacement) (command.Result, error) {
	return command.Result{Message: "opened " + ref.GetPlugin() + "/" + ref.GetSurface()}, nil
}
