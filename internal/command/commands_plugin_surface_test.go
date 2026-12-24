package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestPluginSurfaceCommands(t *testing.T) {
	b := &commandtest.PluginSurface{Got: &command.GetSurfaceResult{
		State: &v1.SurfaceState{Instance: "hello/demo/thread:s-1", Phase: v1.SurfacePhase_SURFACE_PHASE_LIVE},
		View:  &v1.SurfaceView{Instance: "hello/demo/thread:s-1", Version: 4, PageJson: `{"key":"runs","title":"Runs","actions":[{"name":"save","label":"Save"}]}`},
	}}
	reg := newRegistry()
	if err := command.RegisterPluginSurface(reg, b); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	uctx := command.Context{ActiveThreadID: "s-1"}
	res, err := reg.Invoke(ctx, uctx, "plugin.surface", map[string]string{"name": "hello", "surface": "demo"})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"instance hello/demo/thread:s-1: live", "view version 4:\n{\n  \"key\": \"runs\",", "\"label\": \"Save\""} {
		if !strings.Contains(res.Message, want) {
			t.Errorf("surface output lacks %q:\n%s", want, res.Message)
		}
	}
	want := command.GetSurfaceParams{Ref: &v1.SurfaceRef{Plugin: "hello", Surface: "demo", Context: &v1.UiContext{ActiveThreadId: "s-1"}}}
	if got := b.Requests()[0]; !commandtest.Equal(got, want) {
		t.Errorf("request %v, want %v", got, want)
	}
	// --settle asks the daemon to wait for quiet, at most 30 s.
	for settle, ms := range map[string]int{"2s": 2000, "5m": 30000} {
		n := len(b.Requests())
		if _, err := reg.Invoke(ctx, uctx, "plugin.surface", map[string]string{"name": "hello", "surface": "demo", "settle": settle}); err != nil {
			t.Fatal(err)
		}
		if got := b.Requests()[n].(command.GetSurfaceParams).SettleMS; got != ms {
			t.Errorf("--settle %s: SettleMS %d, want %d", settle, got, ms)
		}
	}
	if _, err := reg.Invoke(ctx, uctx, "plugin.surface", map[string]string{"name": "hello", "surface": "demo", "settle": "soon"}); err == nil ||
		!strings.Contains(err.Error(), "not a duration") {
		t.Errorf("bad --settle: %v", err)
	}

	// The act, then the view after a 500 ms settle.
	n := len(b.Requests())
	res, err = reg.Invoke(ctx, uctx, "plugin.act", map[string]string{"name": "hello", "surface": "demo", "action": "save"})
	if err != nil || !strings.HasPrefix(res.Message, "acted on save (view version 4)\ninstance hello/demo/thread:s-1: live\nview version 4:") {
		t.Fatalf("act = %q, %v", res.Message, err)
	}
	reqs := b.Requests()[n:]
	act := reqs[1].(*v1.SurfaceActRequest)
	if act.GetInstance() != "hello/demo/thread:s-1" || act.GetVersion() != 4 || act.GetAction() != "save" {
		t.Errorf("act request %v", act)
	}
	if after := reqs[2].(command.GetSurfaceParams); after.Ref.GetInstance() != "hello/demo/thread:s-1" || after.SettleMS != 500 {
		t.Errorf("view after the act: %v", after)
	}
	if js, _ := res.EncodeJSON(); !strings.HasPrefix(js, `{"instance":"hello/demo/thread:s-1","phase":"live",`) || !strings.Contains(js, `"version":4,`) || !strings.Contains(js, `"acted":"save"`) {
		t.Errorf("act --json %s", js)
	}
	n = len(b.Requests())
	res, err = reg.Invoke(ctx, uctx, "plugin.act", map[string]string{"name": "hello", "surface": "demo", "action": "click", "quiet": "true"})
	if err != nil || res.Message != "acted on click (view version 4)" || len(b.Requests()) != n+2 {
		t.Errorf("act --quiet = %q, %v (%d requests)", res.Message, err, len(b.Requests())-n)
	}
	if _, err := reg.Invoke(ctx, uctx, "plugin.act", map[string]string{"name": "hello", "surface": "demo"}); err == nil || !strings.Contains(err.Error(), "name the action") {
		t.Errorf("act without an action: %v", err)
	}
	res, err = reg.Invoke(ctx, uctx, "plugin.act", map[string]string{"name": "hello", "surface": "demo", "action": "open", "version": "2", "quiet": "true"})
	if err != nil || res.Message != "acted on open (view version 2)" {
		t.Errorf("act with version = %q, %v", res.Message, err)
	}
	b.Got = &command.GetSurfaceResult{State: &v1.SurfaceState{Phase: v1.SurfacePhase_SURFACE_PHASE_NOT_RESPONDING, Message: "no view 10s after opening"}}
	if _, err := reg.Invoke(ctx, uctx, "plugin.act", map[string]string{"name": "hello", "surface": "demo", "action": "x"}); err == nil ||
		!strings.Contains(err.Error(), "sent no view yet (not responding: no view 10s after opening)") {
		t.Errorf("no view: %v", err)
	}
	if got := command.FormatSurface(b.Got); got != "instance : not responding: no view 10s after opening\n(no view yet)" {
		t.Errorf("format %q", got)
	}
}

// checksDetail is pr.get as the part of it with the checks has it, from what the store has.
func checksDetail(ctx context.Context, b command.PullRequestChecksBackend, repo string, number int) (pageapi.PullRequestDetail, error) {
	c, err := command.ReadPullRequestChecks(ctx, b, repo, number)
	if err != nil {
		return pageapi.PullRequestDetail{}, err
	}
	pr := pageapi.PullRequest{Repo: repo, Number: int32(number), URL: c.PullRequest.GetUrl(), State: "open"}
	return pageapi.PullRequestDetail{PullRequest: pr, Commit: pageapi.PullRequestAtCommit{SHA: c.PullRequest.GetHeadSha(), Current: true, Checks: c.Checks}, FetchedAt: c.FetchedAt}, nil
}

func TestPullRequestGet(t *testing.T) {
	at := time.Date(2026, 10, 18, 9, 0, 0, 0, time.UTC)
	b := &commandtest.PullRequestChecks{Res: &command.GetPullRequestResult{
		PullRequest: &v1.PullRequest{Url: "https://github.com/o/r/pull/7", HeadSha: "abc"},
		Checks: []*v1.CheckRun{
			{Id: "CR_2", CheckRunId: 2, WorkflowRunId: 1, Name: "test", Workflow: "CI", Status: v1.CheckStatus_CHECK_STATUS_COMPLETED, Conclusion: v1.CheckConclusion_CHECK_CONCLUSION_FAILURE,
				App: "github-actions", Url: "https://github.com/o/r/actions/runs/1/job/2", StartedAt: timestamppb.New(at), CompletedAt: timestamppb.New(at.Add(time.Minute))},
			{Id: "CR_3", CheckRunId: 3, WorkflowRunId: 1, Name: "lint", Status: v1.CheckStatus_CHECK_STATUS_IN_PROGRESS, Url: "https://github.com/o/r/actions/runs/1/job/3"},
			{Id: "jenkins", Name: "jenkins", Status: v1.CheckStatus_CHECK_STATUS_PENDING, Url: "https://ci.example/1"},
		},
	}}
	reg := newRegistry()
	if err := command.RegisterPullRequestGet(reg); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	// The read pr.get, as internal/pageop has it: a pull request it names, in lower case, or that of a thread.
	data := commandtest.WithData(reg)
	data.AnswerFunc("pr.get", func(raw json.RawMessage) (any, error) {
		var a pageapi.PRGetArgs
		if err := json.Unmarshal(raw, &a); err != nil {
			return nil, err
		}
		switch {
		case a.Number != nil:
			return checksDetail(ctx, b, strings.ToLower(a.Repo), int(*a.Number))
		case a.Thread == "s-1":
			return checksDetail(ctx, b, "o/r", 7)
		}
		return nil, pageapi.Errorf(pageapi.NotFound, "the thread has no pull request")
	})
	tests := []struct {
		name    string
		args    map[string]string
		uctx    command.Context
		wantErr string
		wantReq commandtest.GetPullRequest
	}{
		{"explicit", map[string]string{"repo": "O/R", "number": "7"}, command.Context{}, "", commandtest.GetPullRequest{RepoSlug: "o/r", Number: 7}},
		{"thread", nil, command.Context{ActiveThreadID: "s-1"}, "", commandtest.GetPullRequest{RepoSlug: "o/r", Number: 7}},
		{"thread without one", nil, command.Context{ActiveThreadID: "s-2"}, "has no pull request", commandtest.GetPullRequest{}},
		{"nothing", nil, command.Context{}, "name a pull request", commandtest.GetPullRequest{}},
		{"slug only", map[string]string{"repo": "o/r"}, command.Context{}, "positive pull request number", commandtest.GetPullRequest{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			n := len(b.Requests())
			res, err := reg.Invoke(ctx, tt.uctx, "pr.get", tt.args)
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Errorf("err = %v, want %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got := b.Requests()[n]; !commandtest.Equal(got, tt.wantReq) {
				t.Errorf("request %v", got)
			}
			js, _ := json.Marshal(res.JSON)
			for _, want := range []string{`"repo":"o/r","number":7`, `"checks":{"total":0,`, `"items":[{"id":"CR_2","checkRunId":2,"workflowRunId":1,"name":"test","workflow":"CI","app":"github-actions","provider":"github-actions","status":"completed","conclusion":"failure"`,
				`{"id":"CR_3","checkRunId":3,"workflowRunId":1,"name":"lint","provider":"github-actions","status":"in-progress"`, `{"id":"jenkins","name":"jenkins","provider":"status","status":"pending"`, `"more":false`} {
				if !strings.Contains(string(js), want) {
					t.Errorf("json lacks %s:\n%s", want, js)
				}
			}
			if !strings.Contains(res.Message, "CI / test  failure      github-actions") {
				t.Errorf("message:\n%s", res.Message)
			}
			if strings.Contains(string(js), `"more":true`) || strings.Contains(res.Message, "incomplete") {
				t.Errorf("a whole list is called incomplete:\n%s\n%s", js, res.Message)
			}
		})
	}

	// More checks on the commit than the list has.
	b.Res.ChecksTruncated, b.Res.PullRequest.Checks = true, &v1.CheckRollup{Total: 512}
	res, err := reg.Invoke(ctx, command.Context{}, "pr.get", map[string]string{"repo": "o/r", "number": "7"})
	if err != nil {
		t.Fatal(err)
	}
	if js, _ := json.Marshal(res.JSON); !strings.Contains(string(js), `"total":512,`) || !strings.Contains(string(js), `"more":true`) {
		t.Errorf("json does not say the list is incomplete:\n%s", js)
	}
	if !strings.Contains(res.Message, "(incomplete: lists 3 of 512 checks)\n") {
		t.Errorf("message:\n%s", res.Message)
	}
}

// The text says what the counts in the JSON say, whether or not the checks are listed: a check
// that is counted and not listed yet must not read as "no checks".
func TestPullRequestChecksText(t *testing.T) {
	const pending, success = v1.CheckRollupState_CHECK_ROLLUP_STATE_PENDING, v1.CheckRollupState_CHECK_ROLLUP_STATE_SUCCESS
	passed := &v1.CheckRun{Id: "CR_1", Name: "lint", Status: v1.CheckStatus_CHECK_STATUS_COMPLETED, Conclusion: v1.CheckConclusion_CHECK_CONCLUSION_SUCCESS}
	for _, tt := range []struct {
		name   string
		counts *v1.CheckRollup
		listed []*v1.CheckRun
		want   string // the line after the pull request's
	}{
		{"none", nil, nil, "no checks"},
		{"none of one just opened", nil, nil, "no checks yet: "},
		{"counted, not listed", &v1.CheckRollup{State: pending, Total: 1, Pending: 1}, nil, "pending: 1 pending (not listed yet)"},
		{"expected, none reported", &v1.CheckRollup{State: pending}, nil, "pending (not listed yet)"},
		{"more counted than listed", &v1.CheckRollup{State: pending, Total: 3, Pending: 2, Passed: 1}, []*v1.CheckRun{passed}, "pending: 2 pending, 1 passed"},
		{"all", &v1.CheckRollup{State: success, Total: 1, Passed: 1}, []*v1.CheckRun{passed}, "success: 1 passed"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			pr := &v1.PullRequest{Checks: tt.counts, State: v1.PullRequestState_PULL_REQUEST_STATE_OPEN}
			justOpened := strings.HasSuffix(tt.want, "yet: ")
			if justOpened {
				pr.UpdatedAt = timestamppb.Now()
			}
			b := &commandtest.PullRequestChecks{Res: &command.GetPullRequestResult{PullRequest: pr, Checks: tt.listed}}
			reg := newRegistry()
			if err := command.RegisterPullRequestGet(reg); err != nil {
				t.Fatal(err)
			}
			commandtest.WithData(reg).AnswerFunc("pr.get", func(json.RawMessage) (any, error) {
				return checksDetail(t.Context(), b, "o/r", 7)
			})
			res, err := reg.Invoke(t.Context(), command.Context{}, "pr.get", map[string]string{"repo": "o/r", "number": "7"})
			if err != nil {
				t.Fatal(err)
			}
			lines := strings.Split(res.Message, "\n")
			if lines[1] != tt.want && (!justOpened || !strings.HasPrefix(lines[1], tt.want)) || (len(lines) > 2) != (len(tt.listed) > 0) {
				t.Errorf("message:\n%s\nwant the line %q", res.Message, tt.want)
			}
			if js, _ := json.Marshal(res.JSON); strings.Contains(string(js), `"mayAppearUntil"`) != justOpened {
				t.Errorf("json, which must agree with the text:\n%s", js)
			}
		})
	}
}

func TestHeadlessPageFlags(t *testing.T) {
	b := &commandtest.PluginSurface{}
	r := newRegistry()
	if err := command.RegisterPluginSurface(r, b); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		verb  string
		flags map[string]string
	}{
		{"surface", map[string]string{"model": "true", "watch": "true"}},
		{"surface", map[string]string{"read": "thread.list", "shot": "a.png"}},
		{"surface", map[string]string{"model": "true", "read": "thread.list"}},
		{"surface", map[string]string{"read": "thread.list", "version": "0"}},
		{"surface", map[string]string{"model": "true", "select": "id"}},
		{"surface", map[string]string{"select": "id"}},
		{"surface", map[string]string{"read": "thread.list", "args": "null"}},
		{"surface", map[string]string{"args": "{}"}},
		{"act", map[string]string{"invoke": "thread.pin", "args": "[]"}},
		{"act", map[string]string{"request": "save", "args": "[]"}},
		{"act", map[string]string{"request": "save", "action": "reset"}},
		{"act", map[string]string{"request": "save", "invoke": "thread.pin"}},
		{"act", map[string]string{"invoke": "thread.pin", "args": strings.Repeat(" ", 8192) + "{}"}},
		{"act", map[string]string{"invoke": "thread.pin", "action": "submit"}},
		{"act", map[string]string{"args": "{}", "action": "foo"}},
	} {
		tc.flags["name"], tc.flags["surface"] = "demo", "main"
		if _, err := r.Invoke(t.Context(), command.Context{Origin: command.OriginCLI}, "plugin."+tc.verb, tc.flags); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("flags %v: %v", tc.flags, err)
		}
	}
	for _, origin := range []v1.CallOrigin{command.OriginPage, command.OriginPlugin, command.OriginUnknown} {
		if _, err := r.Invoke(t.Context(), command.Context{Origin: origin}, "plugin.act", map[string]string{"name": "demo", "surface": "main", "invoke": "thread.pin"}, command.Confirmed(true)); err == nil || !strings.Contains(err.Error(), "CLI") {
			t.Errorf("origin %v: %v", origin, err)
		}
	}
	if len(b.Requests()) != 0 {
		t.Fatal("opened a watch on an invalid request")
	}
}

func TestSurfaceTarget(t *testing.T) {
	b := &commandtest.PluginSurface{Got: &command.GetSurfaceResult{State: &v1.SurfaceState{Instance: "demo/detail/pr:a/b#7", Phase: v1.SurfacePhase_SURFACE_PHASE_LIVE}}}
	reg := newRegistry()
	if err := command.RegisterPluginSurface(reg, b); err != nil {
		t.Fatal(err)
	}
	c := command.Context{ActiveThreadID: "s-1", ActiveProjectID: "p-1", Origin: command.OriginCLI}
	args := map[string]string{"name": "demo", "surface": "detail", "repo": "A/b", "number": "7"}
	if _, err := reg.Invoke(t.Context(), c, "plugin.surface", args); err != nil {
		t.Fatal(err)
	}
	ref := b.Requests()[0].(command.GetSurfaceParams).Ref
	if ref.Target != "pr:A/b#7" || ref.Context.ActiveThreadId != "" || ref.Context.ActiveProjectId != "" {
		t.Fatal(ref)
	}
	args["thread"] = "s-2"
	if _, err := reg.Invoke(t.Context(), c, "plugin.surface", args); err != nil {
		t.Fatal(err)
	}
	if ref := b.Requests()[1].(command.GetSurfaceParams).Ref; ref.Context.ActiveThreadId != "s-2" {
		t.Fatal(ref)
	}
	if _, err := reg.Invoke(t.Context(), c, "plugin.surface", map[string]string{"name": "demo", "surface": "viewer", "file": "/wt/a.go"}); err != nil {
		t.Fatal(err)
	}
	if ref := b.Requests()[2].(command.GetSurfaceParams).Ref; ref.Target != "file:/wt/a.go" || ref.Context.ActiveThreadId != "" {
		t.Fatal(ref)
	}
	if _, err := reg.Invoke(t.Context(), c, "plugin.surface", map[string]string{"name": "demo", "surface": "changes", "worktree": "/wt", "thread": "s-2"}); err != nil {
		t.Fatal(err)
	}
	if ref := b.Requests()[3].(command.GetSurfaceParams).Ref; ref.Target != "worktree:/wt" || ref.Context.ActiveThreadId != "s-2" || ref.Context.ActiveWorktreePath != "" {
		t.Fatal(ref)
	}
	for _, bad := range []map[string]string{
		{"worktree": ""}, {"worktree": "/wt", "file": "/wt/a.go"}, {"worktree": "/wt", "project": "p-2"},
		{"file": ""}, {"file": "/wt/a.go", "item": "a"}, {"file": "/wt/a.go", "project": "p-2"},
		{"repo": "A/b"}, {"number": "3"}, {"number": "0", "repo": "a/b"}, {"number": "4294967297", "repo": "a/b"}, {"repo": "a/b", "number": "3", "item": "4"}, {"item": "a", "project": "p-2"}, {"item": ""},
	} {
		bad["name"], bad["surface"] = "demo", "detail"
		if _, err := reg.Invoke(t.Context(), c, "plugin.surface", bad); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("accepted %v: %v", bad, err)
		}
	}
}

// What the page in the app did not catch is said with the state, where an agent looks first.
func TestFormatSurfacePageErrors(t *testing.T) {
	st := &v1.SurfaceState{Instance: "hello/demo/global", Phase: v1.SurfacePhase_SURFACE_PHASE_LIVE, PageErrors: []*v1.PageError{
		{Message: "ReferenceError: nope (ui/app.js:3:5)", Failed: true, Count: 1}, {Message: "Unhandled rejection: gone", Count: 3}}}
	errs := "the page failed in the app: ReferenceError: nope (ui/app.js:3:5)\npage error in the app: Unhandled rejection: gone (3 times)"
	if got, want := command.FormatSurface(&command.GetSurfaceResult{State: st}), "instance hello/demo/global: live\n"+errs+"\n(no view yet)"; got != want {
		t.Errorf("surface: %q, want %q", got, want)
	}
	if got, want := command.FormatSurfaceUpdate(&v1.SurfaceUpdate{Update: &v1.SurfaceUpdate_State{State: st}}), "state: live\n"+errs; got != want {
		t.Errorf("update: %q, want %q", got, want)
	}
}
