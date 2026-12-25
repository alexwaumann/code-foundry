package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

type prThreadFixture struct {
	log     *commandtest.Calls // gh, project and gitops requests, in call order
	reg     *command.Registry
	gh      *commandtest.Gh
	project *commandtest.Project
	thread  *commandtest.Thread
	gitops  *commandtest.GitOps
	emit    *commandtest.Emitter
	data    *commandtest.Data
	// cloned are the refs pr.task cloned; clone is what the clone returns (cloneErr
	// fails it).
	cloned   []string
	clone    *v1.Project
	cloneErr error
}

func newPRThreadFixture(t *testing.T) *prThreadFixture {
	t.Helper()
	f := &prThreadFixture{
		reg: newRegistry(),
		gh: &commandtest.Gh{Detail: &v1.PullRequestDetail{PullRequest: &v1.PullRequest{
			Number: 7, Title: "Fix it", Url: "https://github.com/o/r/pull/7", HeadRef: "fix/it", BaseRef: "main",
		}}},
		project: &commandtest.Project{Projects: []*v1.Project{{Id: "r1", GithubSlug: "o/r", Path: "/src/r", Worktrees: []*v1.Worktree{
			{Path: "/src/r", Branch: "main", IsMain: true},
			{Path: "/wt/topic", Branch: "topic"},
		}}}},
		thread: &commandtest.Thread{},
		gitops: &commandtest.GitOps{},
		emit:   &commandtest.Emitter{},
	}
	f.data = commandtest.WithData(f.reg)
	f.log = &commandtest.Calls{}
	f.gh.Shared, f.project.Shared, f.gitops.Shared = f.log, f.log, f.log
	if err := command.RegisterPullRequestThreads(f.reg, command.PullRequestThreadDeps{
		Gh: f.gh, Project: f.project, Thread: f.thread, GitOps: f.gitops, Emitter: f.emit,
		Clone: func(_ context.Context, ref string, _ func(*v1.CloneProgress)) (*v1.Project, error) {
			f.cloned = append(f.cloned, ref)
			return f.clone, f.cloneErr
		},
	}); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestPullRequestThreadCommandsRegistered(t *testing.T) {
	f := newPRThreadFixture(t)
	for _, name := range []string{"pr.task"} {
		c, ok := f.reg.Get(name)
		if !ok {
			t.Fatalf("%s not registered", name)
		}
		if c.Category != "Pull Request" || c.Confirm != "" || !c.Available(command.Context{}) {
			t.Errorf("%s: category %q, confirm %q, available %v", name, c.Category, c.Confirm, c.Available(command.Context{}))
		}
	}
	if err := command.RegisterPullRequestThreads(newRegistry(), command.PullRequestThreadDeps{}); err == nil {
		t.Error("registered without an Emitter")
	}
}

func TestPullRequestThreadCommands(t *testing.T) {
	detail := func(refresh bool) *v1.GetPullRequestDetailRequest {
		return &v1.GetPullRequestDetailRequest{RepoSlug: "o/r", Number: 7, Refresh: refresh}
	}
	fetch := commandtest.GitFetch{WorktreePath: "/src/r", Remote: "origin", Branch: "fix/it"}
	create := command.CreateWorktreeParams{ProjectID: "r1", Branch: "fix/it", BaseRef: "origin/fix/it"}
	list := commandtest.ListProjects{}
	addWorktree := func(wt *v1.Worktree) func(*prThreadFixture) {
		return func(f *prThreadFixture) {
			f.project.Projects[0].Worktrees = append(f.project.Projects[0].Worktrees, wt)
		}
	}
	tests := []struct {
		name    string
		cmd     string
		args    map[string]string
		uctx    command.Context
		setup   func(*prThreadFixture)
		wantReq []any // gh, project and gitops requests, in call order
		// wantThread checks the CreateThreadParams (prompt by prefix and contents).
		wantThread   command.CreateThreadParams
		wantPrompt   string
		wantInPrompt []string
		wantMsg      string
		wantErr      error
		wantCode     connect.Code
		wantErrMsg   string
	}{
		{name: "explain in the main worktree with model and effort, not refreshed", cmd: "pr.task",
			args:       map[string]string{"kind": "explain", "repo": "o/r", "number": "7", "model": "claude-haiku-5-5[1m]", "effort": "medium"},
			wantReq:    []any{detail(false), list},
			wantThread: command.CreateThreadParams{ProjectID: "r1", WorktreePath: "/src/r", Model: "claude-haiku-5-5[1m]", Effort: "medium"},
			wantPrompt: "Explain this pull request.\n\nThe pull request is #7, titled `Fix it`",
			wantMsg:    "Started thread s1 for PR #7"},
		{name: "ask in the active worktree of the clone, not refreshed", cmd: "pr.task",
			args:       map[string]string{"kind": "ask", "repo": "O/R", "number": "7", "text": "/why?"},
			uctx:       command.Context{ActiveWorktreePath: "/wt/topic"},
			wantReq:    []any{&v1.GetPullRequestDetailRequest{RepoSlug: "O/R", Number: 7}, list},
			wantThread: command.CreateThreadParams{ProjectID: "r1", WorktreePath: "/wt/topic"},
			wantPrompt: "Question about PR #7:\n/why?\n\nThe pull request is #7",
			wantMsg:    "Started thread s1 for PR #7"},
		{name: "ask needs a question", cmd: "pr.task",
			args:    map[string]string{"kind": "ask", "repo": "o/r", "number": "7", "text": " \x1b "},
			wantReq: []any{},
			wantErr: command.ErrInvalidArgs},
		{name: "ask: a prompt over the hard limit fails before any change", cmd: "pr.task",
			args:       map[string]string{"kind": "ask", "repo": "o/r", "number": "7", "text": strings.Repeat("q", command.MaxPRPromptBytes)},
			wantReq:    []any{detail(false)},
			wantCode:   connect.CodeInvalidArgument,
			wantErrMsg: "the prompt for #7 would be 201 KiB, over the 200 KiB a thread can start with"},
		{name: "explain with an explicit worktree skips the project list", cmd: "pr.task",
			args:       map[string]string{"kind": "explain", "repo": "o/r", "number": "7", "worktree": "/some/where"},
			wantReq:    []any{detail(false)},
			wantThread: command.CreateThreadParams{WorktreePath: "/some/where"},
			wantPrompt: "Explain this pull request.",
			wantMsg:    "Started thread s1 for PR #7"},
		{name: "explain: no clone registered", cmd: "pr.task",
			args:     map[string]string{"kind": "explain", "repo": "a/b", "number": "7"},
			wantCode: connect.CodeFailedPrecondition},
		{name: "explain: bad number", cmd: "pr.task",
			args:    map[string]string{"kind": "explain", "repo": "o/r", "number": "0"},
			wantErr: command.ErrInvalidArgs},
		{name: "explain: pull request not found keeps its code", cmd: "pr.task",
			args: map[string]string{"kind": "explain", "repo": "o/r", "number": "7"},
			setup: func(f *prThreadFixture) {
				f.gh.Err = connect.NewError(connect.CodeNotFound, errors.New("no such pull request"))
			},
			wantCode: connect.CodeNotFound, wantErrMsg: "read #7: no such pull request"},
		{name: "explain: a project list failure keeps its code", cmd: "pr.task",
			args: map[string]string{"kind": "explain", "repo": "o/r", "number": "7"},
			setup: func(f *prThreadFixture) {
				f.project.Err = connect.NewError(connect.CodeUnavailable, errors.New("daemon busy"))
			},
			wantReq:  []any{detail(false), list},
			wantCode: connect.CodeUnavailable, wantErrMsg: "list projects: daemon busy"},
		{name: "fix on the head branch's worktree, refreshed, with its state in the prompt", cmd: "pr.task",
			args:       map[string]string{"kind": "findings", "repo": "o/r", "number": "7"},
			setup:      addWorktree(&v1.Worktree{Path: "/wt/fix-it", Branch: "fix/it", Status: &v1.GitStatus{Upstream: "origin/fix/it", Behind: 2, Dirty: true}}),
			wantReq:    []any{detail(true), list},
			wantThread: command.CreateThreadParams{ProjectID: "r1", WorktreePath: "/wt/fix-it"},
			wantPrompt: "Fix the actionable findings on PR #7",
			wantInPrompt: []string{
				"\nBefore changing anything, make sure the checkout is up to date with `origin/fix/it`",
				"\nThe checkout is 2 commits behind its upstream.\nThe checkout has uncommitted changes; do not discard them.\n",
			},
			wantMsg: "Started thread s1 for PR #7"},
		{name: "fix with an explicit worktree reads its state", cmd: "pr.task",
			args:         map[string]string{"kind": "findings", "repo": "o/r", "number": "7", "worktree": "/wt/topic/"},
			setup:        func(f *prThreadFixture) { f.project.Projects[0].Worktrees[1].Status = &v1.GitStatus{Dirty: true} },
			wantReq:      []any{detail(true), list},
			wantThread:   command.CreateThreadParams{WorktreePath: "/wt/topic"},
			wantPrompt:   "Fix the actionable findings on PR #7",
			wantInPrompt: []string{"\nThe checkout has uncommitted changes; do not discard them.\n"},
			wantMsg:      "Started thread s1 for PR #7"},
		{name: "fix with an explicit worktree goes ahead when the list fails", cmd: "pr.task",
			args: map[string]string{"kind": "findings", "repo": "o/r", "number": "7", "worktree": "/wt/topic"},
			setup: func(f *prThreadFixture) {
				f.project.Err = connect.NewError(connect.CodeUnavailable, errors.New("daemon busy"))
			},
			wantReq:    []any{detail(true), list},
			wantThread: command.CreateThreadParams{WorktreePath: "/wt/topic"},
			wantPrompt: "Fix the actionable findings on PR #7",
			wantMsg:    "Started thread s1 for PR #7"},
		{name: "fix fetches the head branch from origin, then creates its worktree", cmd: "pr.task",
			args:       map[string]string{"kind": "findings", "repo": "o/r", "number": "7"},
			wantReq:    []any{detail(true), list, fetch, create},
			wantThread: command.CreateThreadParams{ProjectID: "r1", WorktreePath: "/wt/fix/it"},
			wantPrompt: "Fix the actionable findings on PR #7",
			wantMsg:    "Started thread s1 for PR #7"},
		{name: "fix: a failed fetch stops before creating a worktree", cmd: "pr.task",
			args: map[string]string{"kind": "findings", "repo": "o/r", "number": "7"},
			setup: func(f *prThreadFixture) {
				f.gitops.Op = &v1.GitOp{State: v1.GitOpState_GIT_OP_STATE_FAILED, Title: "Fetch r", Summary: "no network"}
			},
			wantReq:  []any{detail(true), list, fetch},
			wantCode: connect.CodeUnknown, wantErrMsg: "fetch origin/fix/it: "},
		{name: "fix: a create failure keeps its code and names the step", cmd: "pr.task",
			args: map[string]string{"kind": "findings", "repo": "o/r", "number": "7"},
			setup: func(f *prThreadFixture) {
				f.project.CreateWorktreeErr = connect.NewError(connect.CodeInternal, errors.New("disk full"))
			},
			wantReq:  []any{detail(true), list, fetch, create},
			wantCode: connect.CodeInternal, wantErrMsg: "create a worktree for fix/it: disk full"},
		{name: "fix: a create conflict with nothing on the head re-lists once and fails", cmd: "pr.task",
			args: map[string]string{"kind": "findings", "repo": "o/r", "number": "7"},
			setup: func(f *prThreadFixture) {
				f.project.CreateWorktreeErr = connect.NewError(connect.CodeFailedPrecondition, errors.New("already exists"))
			},
			wantReq:  []any{detail(true), list, fetch, create, list},
			wantCode: connect.CodeFailedPrecondition, wantErrMsg: "create a worktree for fix/it: already exists"},
		{name: "fix: a concurrent run created the worktree, which is used", cmd: "pr.task",
			args: map[string]string{"kind": "findings", "repo": "o/r", "number": "7"},
			setup: func(f *prThreadFixture) {
				f.project.CreateWorktreeErr = connect.NewError(connect.CodeFailedPrecondition, errors.New("already exists"))
				f.project.OnCreateWorktree = func(command.CreateWorktreeParams) {
					addWorktree(&v1.Worktree{Path: "/wt/other-run", Branch: "fix/it", Status: &v1.GitStatus{Behind: 1}})(f)
				}
			},
			wantReq:      []any{detail(true), list, fetch, create, list},
			wantThread:   command.CreateThreadParams{ProjectID: "r1", WorktreePath: "/wt/other-run"},
			wantPrompt:   "Fix the actionable findings on PR #7",
			wantInPrompt: []string{"\nThe checkout is 1 commit behind its upstream.\n"},
			wantMsg:      "Started thread s1 for PR #7"},
		{name: "fix: a fork without a worktree", cmd: "pr.task",
			args:       map[string]string{"kind": "findings", "repo": "o/r", "number": "7"},
			setup:      func(f *prThreadFixture) { f.gh.Detail.PullRequest.IsCrossRepository = true },
			wantReq:    []any{detail(true), list},
			wantCode:   connect.CodeFailedPrecondition,
			wantErrMsg: "`gh pr checkout 7`"},
		{name: "fix: a fork's head found by commit", cmd: "pr.task",
			args: map[string]string{"kind": "findings", "repo": "o/r", "number": "7"},
			setup: func(f *prThreadFixture) {
				f.gh.Detail.PullRequest.IsCrossRepository, f.gh.Detail.PullRequest.HeadSha = true, "c0ffee"
				addWorktree(&v1.Worktree{Path: "/wt/fix-it", Branch: "fix/it", Head: "0ld"})(f) // same name, other commit
				addWorktree(&v1.Worktree{Path: "/wt/pr-7", Branch: "pr-7", Head: "c0ffee"})(f)
			},
			wantReq:      []any{detail(true), list},
			wantThread:   command.CreateThreadParams{ProjectID: "r1", WorktreePath: "/wt/pr-7"},
			wantPrompt:   "Fix the actionable findings on PR #7",
			wantInPrompt: []string{"on the contributor's fork (for example with `gh pr checkout 7`)"},
			wantMsg:      "Started thread s1 for PR #7"},
		{name: "thread create failure keeps its code", cmd: "pr.task",
			args: map[string]string{"kind": "explain", "repo": "o/r", "number": "7"},
			setup: func(f *prThreadFixture) {
				f.thread.Err = connect.NewError(connect.CodeFailedPrecondition, errors.New("not trusted"))
			},
			wantCode: connect.CodeFailedPrecondition, wantErrMsg: "start thread: not trusted"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newPRThreadFixture(t)
			if tt.setup != nil {
				tt.setup(f)
			}
			res, err := f.reg.Invoke(context.Background(), tt.uctx, tt.cmd, tt.args)
			if tt.wantReq != nil {
				got := f.log.Requests()
				if len(got) != len(tt.wantReq) {
					t.Fatalf("requests = %v, want %v", got, tt.wantReq)
				}
				for i := range got {
					if !commandtest.Equal(got[i], tt.wantReq[i]) {
						t.Errorf("request %d = %v, want %v", i, got[i], tt.wantReq[i])
					}
				}
			}
			switch {
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
				if ce := new(connect.Error); !errors.As(err, &ce) || !strings.Contains(ce.Message(), tt.wantErrMsg) {
					t.Errorf("err = %v, want a message containing %q", err, tt.wantErrMsg)
				}
			case err != nil:
				t.Fatal(err)
			}
			if err != nil {
				if f.thread.Err == nil && len(f.thread.Requests()) != 0 {
					t.Errorf("thread requests = %v, want none", f.thread.Requests())
				}
				if len(f.emit.Intents()) != 0 {
					t.Errorf("intents = %v, want none", f.emit.Intents())
				}
				return
			}
			sessReqs := f.thread.Requests()
			if len(sessReqs) != 1 {
				t.Fatalf("thread requests = %v", sessReqs)
			}
			got := sessReqs[0].(command.CreateThreadParams)
			if !strings.HasPrefix(got.InitialPrompt, tt.wantPrompt) {
				t.Errorf("prompt = %q, want prefix %q", got.InitialPrompt, tt.wantPrompt)
			}
			for _, want := range tt.wantInPrompt {
				if !strings.Contains(got.InitialPrompt, want) {
					t.Errorf("prompt = %q, want it to contain %q", got.InitialPrompt, want)
				}
			}
			got.InitialPrompt = ""
			if !commandtest.Equal(got, tt.wantThread) {
				t.Errorf("create = %v, want %v", got, tt.wantThread)
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			// --json is the thread as its creation answered it, with nothing read after.
			if js, ok := res.JSON.(command.PRTaskResult); !ok || js.ThreadID != "s1" || len(f.data.Asked()) != 0 {
				t.Errorf("JSON %+v after reads %v, want the thread s1 as created", res.JSON, f.data.Asked())
			}
			intents := f.emit.Intents()
			if len(intents) != 1 || intents[0].GetFocusThread().GetThreadId() != "s1" {
				t.Errorf("intents = %v, want FocusThread s1", intents)
			}
		})
	}
}

// The pull request thread starters mark a model or effort the settings' default filled in
// as defaulted, like thread.new (commands_thread_defaulted_test.go).
func TestPullRequestThreadsMarkDefaultedModel(t *testing.T) {
	commands := []struct {
		name string
		args map[string]string
	}{
		{"pr.task", map[string]string{"repo": "o/r", "number": "7", "kind": "explain"}},
		{"pr.task", map[string]string{"repo": "o/r", "number": "7", "kind": "conflicts"}},
	}
	tests := []struct {
		name                string
		args                map[string]string
		modelDef, effortDef bool
	}{
		{"both from the settings", map[string]string{}, true, true},
		{"explicit model", map[string]string{"model": "claude-haiku-5-5[1m]"}, false, true},
		{"both explicit", map[string]string{"model": "claude-haiku-5-5[1m]", "effort": "low"}, false, false},
	}
	for _, c := range commands {
		for _, tt := range tests {
			t.Run(c.args["kind"]+": "+tt.name, func(t *testing.T) {
				f := newPRThreadFixture(t)
				f.reg.SetOverrides(command.Overrides{ArgDefaults: map[string]map[string]string{
					c.name: {"model": "claude-sonnet-5-5[1m]", "effort": "medium"},
				}})
				args := maps.Clone(c.args)
				maps.Copy(args, tt.args)
				if _, err := f.reg.Invoke(context.Background(), command.Context{}, c.name, args); err != nil {
					t.Fatal(err)
				}
				// Without a thread the rule asks for the threads first (commands_prtask_route.go).
				reqs := slices.DeleteFunc(f.thread.Requests(), func(r any) bool { _, list := r.(*v1.ListThreadsRequest); return list })
				if len(reqs) != 1 {
					t.Fatalf("thread requests = %v", reqs)
				}
				r, ok := reqs[0].(command.CreateThreadParams)
				if !ok || r.Model == "" || r.Effort == "" || r.ModelDefaulted != tt.modelDef || r.EffortDefaulted != tt.effortDef {
					t.Errorf("request = %v, want model defaulted %v, effort defaulted %v", reqs[0], tt.modelDef, tt.effortDef)
				}
			})
		}
	}
}

// pr.task ask's thread is made when a read after it would fail: --json is the thread as its
// creation answered it, so that a caller does not start it again.
func TestPRAskThreadStandsWhenAReadFails(t *testing.T) {
	f := newPRThreadFixture(t)
	f.data.AnswerFunc("thread.list", func(json.RawMessage) (any, error) { return nil, errors.New("the daemon is shutting down") })
	res, err := f.reg.Invoke(t.Context(), command.Context{ActiveWorktreePath: "/wt/topic"}, "pr.task", map[string]string{"repo": "O/R", "number": "7", "kind": "ask", "text": "Why?"})
	if err != nil {
		t.Fatalf("err = %v, want the thread", err)
	}
	created := 0
	for _, req := range f.thread.Requests() {
		if _, ok := req.(command.CreateThreadParams); ok {
			created++
		}
	}
	if js, ok := res.JSON.(command.PRTaskResult); created != 1 || !ok || js.ThreadID != "s1" || res.Message != "Started thread s1 for PR #7" {
		t.Errorf("%d made; message %q, json %+v", created, res.Message, res.JSON)
	}
}
