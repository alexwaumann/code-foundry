package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/composer"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// appActions are the providers of the app's own actions and navigations.
func appActions(t *testing.T) []plugin.Provider {
	t.Helper()
	all, err := pageop.Providers(pageoptest.Deps())
	if err != nil {
		t.Fatal(err)
	}
	return slices.DeleteFunc(all, func(p plugin.Provider) bool { return p.Operation().Kind == pageapi.Read })
}

func actionEnv(t *testing.T) (*env, *commandtest.Gh, *atomic.Int64) {
	t.Helper()
	var clock atomic.Int64
	clock.Store(time.Now().Unix())
	e := newEnv(t, func(o *plugin.Options) {
		o.Now = func() time.Time { return time.Unix(clock.Load(), 0) }
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
		o.Providers = appActions(t)
	})
	gh := &commandtest.Gh{}
	if err := command.RegisterPullRequest(e.reg, gh, nil); err != nil {
		t.Fatal(err)
	}
	return e, gh, &clock
}

func TestFrontendPRActions(t *testing.T) { onBothPages(t, testFrontendPRActions) }

func testFrontendPRActions(t *testing.T, backend bool) {
	e, gh, _ := actionEnv(t)
	e.backend = backend
	req, _, _, call := e.frontendCalls()
	req.Interactive = true
	bad := plugin.ErrInvalidArgument
	const target = `{"repo":"Org/Repo","number":7`
	for _, tc := range []struct{ command, args string }{
		{"pr.close", target + `,"approved":true}`},
		{"pr.close", `{"repo":"x/..","number":7}`},
		{"pr.close", `{"repo":"a/b","number":0}`},
		{"pr.checkbox", target + `,"index":-1,"text":"a","checked":true}`},
		{"pr.checkbox", target + `,"index":1,"text":"a","checked":"true"}`},
		{"pr.merge", target + `,"method":"squash"}`},
		{"pr.merge", target + `,"method":"rebase","head":"short"}`},
		{"pr.review", target + `,"verdict":"approve","head":"short"}`},
		{"pr.review", target + `,"verdict":"approve","head":""}`},
		{"pr.auto-merge", target + `,"method":"squash","on":false}`},
		{"pr.auto-merge", target + `,"on":true}`},
		{"pr.review", target + `,"verdict":"request-changes","head":"` + strings.Repeat("a", 40) + `"}`},
		{"pr.request-review", target + `,"kind":"bot","login":"ada"}`},
		{"pr.comment", target + `,"body":"  "}`},
	} {
		call(req, false, tc.command, tc.args, bad)
	}
	if len(gh.Requests()) != 0 {
		t.Fatal("invalid input reached the GitHub service")
	}
	for _, tc := range []struct{ command, args string }{
		{"pr.checkbox", target + `,"index":0,"text":"task","checked":true}`},
		{"pr.checkbox", target + `,"index":1,"text":"","checked":false}`},
		{"pr.checkbox", target + `,"index":2,"checked":false}`}, // an empty task: the text left out
		{"pr.request-review", target + `,"login":"ada","requested":false}`},
		{"pr.review", target + `,"verdict":"comment","body":"please check","head":"` + strings.Repeat("a", 40) + `"}`},
		{"pr.comment", target + `,"body":"@local-file"}`},
		{"pr.auto-merge", target + `,"on":false}`},
		{"pr.draft", target + `,"draft":false}`},
		{"pr.draft", target + "}"},
		{"pr.close", target + `,"closed":false}`},
	} {
		r := call(req, false, tc.command, tc.args, nil)
		want := ""
		if tc.command == "pr.review" {
			want = `{"commitSha":"` + strings.Repeat("a", 40) + `"}`
		}
		if r.Asked || r.Confirmation != nil || string(r.JSON) != want {
			t.Errorf("%s: unexpected result %+v", tc.command, r)
		}
	}
	got := gh.Requests()
	if len(got) != 10 {
		t.Fatal(got)
	}
	if box := got[0].(command.SetPullRequestCheckboxParams); box.Index != 0 || !box.Checked || box.Text != "task" || box.RepoSlug != "org/repo" || box.Number != 7 {
		t.Fatal(box)
	}
	if box := got[2].(command.SetPullRequestCheckboxParams); box.Index != 2 || box.Text != "" {
		t.Fatal(box)
	}
	if got[3].(command.SetReviewRequestParams).Requested || got[4].(command.SubmitPullRequestReviewParams).Body != "please check" || got[4].(command.SubmitPullRequestReviewParams).ExpectedHeadSHA != strings.Repeat("a", 40) || got[5].(commandtest.AddPullRequestComment).Body != "@local-file" {
		t.Fatal(got)
	}
}

// With ask, what a page's call leaves out is the command's dialog's to ask (command.Ask): the
// page's arguments are not refused for it, and the call goes to the dialog, which here has no
// window to open in. Without ask they are refused as ever, and nothing reaches GitHub.
func TestPageAskLeavesArgumentsToTheDialog(t *testing.T) {
	e, gh, _ := actionEnv(t)
	req, _, _, call := e.frontendCalls()
	req.Interactive = true
	head := strings.Repeat("a", 40)
	target := `{"repo":"o/r","number":7,"head":"` + head + `"}`
	call(req, false, "pr.merge", target, plugin.ErrInvalidArgument)
	call(req, false, "pr.review", target, plugin.ErrInvalidArgument)
	comment := `{"repo":"o/r","number":7}`
	call(req, false, "pr.comment", comment, plugin.ErrInvalidArgument)
	call(req, false, "pr.comment", `{"repo":"o/r","number":7,"body":" \n"}`, plugin.ErrInvalidArgument)
	req.Ask = true
	call(req, false, "pr.review", `{"repo":"o/r","number":7,"head":"short"}`, plugin.ErrInvalidArgument)
	for _, tt := range []struct{ name, args, dialog string }{
		{"pr.merge", target, "the merge dialog"}, {"pr.review", target, "the review dialog"}, {"pr.comment", comment, "the comment dialog"},
	} {
		req.Command, req.ArgsJSON = tt.name, tt.args
		_, err := e.m.CallFrontend(t.Context(), req)
		if err == nil || errors.Is(err, plugin.ErrInvalidArgument) || !strings.Contains(err.Error(), tt.dialog) {
			t.Errorf("%s with ask: %v, want the call at %s", tt.name, err, tt.dialog)
		}
	}
	if len(gh.Requests()) != 0 {
		t.Fatal("a call with ask reached the GitHub service")
	}
}

func TestPageReviewBodyBudget(t *testing.T) {
	e, gh, _ := actionEnv(t)
	req, _, _, call := e.frontendCalls()
	req.Interactive = true
	const target = `{"repo":"o/r","number":7,`
	review := target + `"head":"` + strings.Repeat("a", 40) + `",`
	emoji := strings.Repeat("🧪", 65536)
	escaped := strings.Repeat("<", 65536)
	body, err := json.Marshal(escaped)
	if err != nil {
		t.Fatal(err)
	}
	call(req, false, "pr.review", review+`"verdict":"request-changes","body":"`+emoji+`"}`, nil)
	call(req, false, "pr.comment", target+`"body":`+string(body)+"}", nil)
	for _, tc := range []struct{ command, args string }{
		{"pr.review", review + `"verdict":"approve","body":"` + emoji + `x"}`},
		{"pr.comment", target + `"body":"` + emoji + `x"}`},
		{"pr.comment", target + strings.Repeat(" ", 8192) + `"body":"ok"}`},
		{"pr.comment", target + `"body":"` + strings.Repeat(" ", 400<<10) + `ok"}`},
		{"pr.checkbox", target + `"index":1,"checked":true,"text":"` + emoji + `"}`},
	} {
		call(req, false, tc.command, tc.args, plugin.ErrInvalidArgument)
	}
	got := gh.Requests()
	if len(got) != 2 || got[0].(command.SubmitPullRequestReviewParams).Body != emoji || got[1].(commandtest.AddPullRequestComment).Body != escaped {
		t.Fatal("unexpected review or comment submission")
	}
}

func TestFrontendConfirmation(t *testing.T) {
	e, gh, clock := actionEnv(t)
	board, linked, w, call := e.frontendCalls()
	board.Interactive, linked.Interactive = true, true
	denied := plugin.ErrFailedPrecondition
	const target = `{"repo":"owner/repo","number":7}`
	const other = `{"repo":"owner/repo","number":8}`
	const merge = `{"repo":"owner/repo","number":7,"head":"abcdabcdabcdabcdabcdabcdabcdabcdabcdabcd","method":"squash","deleteBranch":true}`
	ask := call(board, false, "pr.merge", merge, nil)
	q := ask.Confirmation
	if !ask.Asked || q == nil || q.ID == "" || q.Caller != "demo" || q.Tone != "success" || !strings.Contains(q.Message, "#7") {
		t.Fatalf("bad prompt %+v", q)
	}
	call(board, false, "pr.merge", merge, denied)
	yes := board
	yes.Approved = true
	call(yes, false, "pr.merge", merge, plugin.ErrInvalidArgument)
	yes.ConfirmationID = q.ID
	call(yes, false, "pr.merge", strings.Replace(merge, "squash", "rebase", 1), denied)
	call(yes, false, "pr.close", target, denied)
	wrong := linked
	wrong.Approved, wrong.ConfirmationID = true, q.ID
	call(wrong, false, "pr.merge", merge, denied)
	// The yes to a question is never sent again by itself, whatever refused it: the act it
	// answers began, and asked.
	stale := yes
	stale.Version++
	call(stale, false, "pr.merge", merge, denied)
	done := call(yes, false, "pr.merge", merge, nil)
	if done.Asked || done.Confirmation != nil || done.Message == "" || string(done.JSON) != `{"merged":true,"branchDeleted":true,"autoMerge":false}` {
		t.Fatal(done)
	}
	call(yes, false, "pr.merge", merge, denied)
	got := gh.Requests()
	if len(got) != 2 {
		t.Fatalf("expected one detail and one merge, got %v", got)
	}
	if m := got[1].(command.MergePullRequestParams); !m.DeleteBranch || m.ExpectedHeadSHA != strings.Repeat("abcd", 10) || m.Number != 7 {
		t.Fatal(m)
	}
	// Decline consumes only its own question. A failed submission never
	// becomes a fresh action.
	decline := board
	decline.ConfirmationID = call(board, false, "pr.revert", target, nil).Confirmation.ID
	yes.ConfirmationID = call(board, false, "pr.revert", other, nil).Confirmation.ID
	call(decline, false, "pr.revert", other, denied)
	call(decline, false, "pr.revert", target, nil)
	decline.Approved = true
	call(decline, false, "pr.revert", target, denied)
	if len(gh.Requests()) != 2 {
		t.Fatal("declined action executed")
	}
	// A question waits as long as the user takes: a yes an hour later runs what it asked, once.
	clock.Add(3600)
	call(yes, false, "pr.revert", other, nil)
	call(yes, false, "pr.revert", other, denied)
	if len(gh.Requests()) == 2 {
		t.Fatal("a late yes ran nothing")
	}
	base := len(gh.Requests())
	yes.ConfirmationID = call(board, false, "pr.merge", merge, nil).Confirmation.ID
	gh.Err = errors.New("head changed")
	call(yes, false, "pr.merge", merge, denied)
	call(yes, false, "pr.merge", merge, denied)
	if len(gh.Requests()) != base+2 {
		t.Fatal("failed merge was retried")
	}
	gh.Err = nil
	linked.ConfirmationID = call(linked, false, "pr.close", target, nil).Confirmation.ID
	linked.Approved = true
	w.cancel()
	for range w.ch {
	}
	call(linked, false, "pr.close", target, denied)
}

func TestPageLifecycleResults(t *testing.T) {
	e, gh, _ := actionEnv(t)
	req, _, _, call := e.frontendCalls()
	req.Interactive = true
	gh.Merge = &command.MergePullRequestResult{Message: "Accepted, still open", SHA: "private"}
	const target = `{"repo":"owner/repo","number":7}`
	const merge = `{"repo":"owner/repo","number":7,"method":"merge","head":"abcdabcdabcdabcdabcdabcdabcdabcdabcdabcd"}`
	for _, tc := range []struct{ name, args, want string }{
		{"pr.merge", merge, `{"merged":false,"branchDeleted":false,"autoMerge":false}`},
		{"pr.revert", target, `{"number":99}`},
	} {
		ask := call(req, false, tc.name, tc.args, nil)
		if !ask.Asked || ask.Confirmation == nil || len(ask.JSON) != 0 {
			t.Fatal(ask)
		}
		yes := req
		yes.Approved, yes.ConfirmationID = true, ask.Confirmation.ID
		result := call(yes, false, tc.name, tc.args, nil)
		if string(result.JSON) != tc.want {
			t.Errorf("%s returned %s, want %s", tc.name, result.JSON, tc.want)
		}
	}
}

// A page in a thread's tab stages text in that thread, and any page in one that it names.
func TestPagesStageText(t *testing.T) {
	e, _, _ := actionEnv(t)
	emit, held := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}, composer.New()
	if err := command.RegisterComposer(e.reg, command.ComposerDeps{Emitter: emit, Thread: &commandtest.Thread{}, Viewed: func(id string) bool { return id == "s-1" }, Held: held}); err != nil {
		t.Fatal(err)
	}
	board, linked, _, call := e.frontendCalls()
	board.Interactive, linked.Interactive = true, true
	for _, tc := range []struct {
		page       plugin.FrontendCall
		args, want string
	}{
		{linked, `{"text":"a"}`, `{"shown":true,"threadId":"s-1"}`},
		{linked, `{"text":"b","thread":"s-2"}`, `{"shown":false,"threadId":"s-2"}`},
		{board, `{"text":"c","thread":"s-1"}`, `{"shown":true,"threadId":"s-1"}`},
	} {
		if r := call(tc.page, false, "composer.stage", tc.args, nil); string(r.JSON) != tc.want || r.Asked {
			t.Errorf("%s: %+v, want %s", tc.args, r, tc.want)
		}
	}
	call(board, false, "composer.stage", `{"text":"d"}`, plugin.ErrInvalidArgument)
	// No plugin's page types into a shell: nobody was asked whether it may run programs.
	call(linked, false, "terminal.new", `{"run":"make"}`, plugin.ErrInvalidArgument)
	var got []string
	for _, i := range emit.Intents() {
		got = append(got, i.GetStageComposer().GetThreadId())
	}
	// Every window hears of each, whether it shows that thread or not: shown says whether one does.
	if want := []string{"s-1", "s-2", "s-1"}; !slices.Equal(got, want) {
		t.Errorf("told the windows of %q, want %q", got, want)
	}
	for id, want := range map[string][]string{"s-1": {"a", "c"}, "s-2": {"b"}} {
		var texts []string
		for _, st := range held.Take(id) {
			texts = append(texts, st.Text)
		}
		if !slices.Equal(texts, want) {
			t.Errorf("held for %s %q, want %q", id, texts, want)
		}
	}
}

func TestFrontendConcurrentApproval(t *testing.T) {
	e, _, _ := actionEnv(t)
	var ran atomic.Int32
	if err := e.reg.Register(command.Command{Name: "thread.rename", Title: "Rename", Category: "Thread",
		Args:    []command.ArgSpec{{Name: "thread", Type: command.String}, {Name: "name", Type: command.String}},
		Confirm: "Rename to {name}?", Run: func(ctx context.Context, _ command.Context, _ command.Args) (command.Result, error) {
			if !command.ConfirmedIn(ctx) {
				t.Error("registry did not see approval")
			}
			ran.Add(1)
			return command.Result{}, nil
		}}); err != nil {
		t.Fatal(err)
	}
	_, req, _, call := e.frontendCalls()
	req.Command, req.ArgsJSON, req.Interactive = "thread.rename", `{"name":"next"}`, true
	req.ConfirmationID = call(req, false, req.Command, req.ArgsJSON, nil).Confirmation.ID
	req.Approved = true
	errs := make(chan error, 2)
	for range 2 {
		go func() { _, err := e.m.CallFrontend(t.Context(), req); errs <- err }()
	}
	a, b := <-errs, <-errs
	if ran.Load() != 1 || (a == nil) == (b == nil) || !errors.Is(errors.Join(a, b), plugin.ErrFailedPrecondition) {
		t.Fatal(ran.Load(), a, b)
	}
}

func TestActionOutlivesItsPage(t *testing.T) { onBothPages(t, testActionOutlivesItsPage) }

// An action that has begun runs to its end and says how that was, though the tab is closed or
// the plugin turned off meanwhile. A question that is still open then runs nothing.
func testActionOutlivesItsPage(t *testing.T, backend bool) {
	for name, tc := range map[string]struct {
		off  bool
		fail error
	}{
		"closed": {}, "closed, and it fails": {fail: errors.New("the branch is protected")}, "plugin off": {off: true},
	} {
		t.Run(name, func(t *testing.T) {
			e, _, _ := actionEnv(t)
			e.backend = backend
			running, release := make(chan struct{}), make(chan struct{})
			var ran atomic.Int32
			if err := e.reg.Register(command.Command{Name: "thread.rename", Title: "Rename", Category: "Thread",
				Args:    []command.ArgSpec{{Name: "thread", Type: command.String}, {Name: "name", Type: command.String}},
				Confirm: "Rename to {name}?", Run: func(ctx context.Context, _ command.Context, _ command.Args) (command.Result, error) {
					ran.Add(1)
					close(running)
					<-release
					// Whatever would stop it has its turn.
					for range 10_000 {
						runtime.Gosched()
					}
					return command.Result{Message: "Renamed"}, errors.Join(ctx.Err(), tc.fail)
				}}); err != nil {
				t.Fatal(err)
			}
			_, req, w, call := e.frontendCalls()
			req.Command, req.Interactive = "thread.rename", true
			left := req
			left.ArgsJSON = `{"name":"never"}`
			left.ConfirmationID = call(left, false, left.Command, left.ArgsJSON, nil).Confirmation.ID
			left.Approved = true
			req.ArgsJSON = `{"name":"next"}`
			req.ConfirmationID = call(req, false, req.Command, req.ArgsJSON, nil).Confirmation.ID
			req.Approved = true
			type end struct {
				res plugin.FrontendResult
				err error
			}
			ended := make(chan end, 1)
			go func() {
				res, err := e.m.CallFrontend(t.Context(), req)
				ended <- end{res, err}
			}()
			<-running
			if tc.off {
				if _, err := e.m.Disable(t.Context(), "demo"); err != nil {
					t.Fatal(err)
				}
			} else {
				w.cancel()
				for range w.ch {
				}
			}
			call(left, false, left.Command, left.ArgsJSON, plugin.ErrFailedPrecondition)
			close(release)
			got := <-ended
			if tc.fail != nil {
				if got.err == nil || !strings.Contains(got.err.Error(), tc.fail.Error()) || strings.Contains(got.err.Error(), context.Canceled.Error()) {
					t.Errorf("got %v, want %v", got.err, tc.fail)
				}
			} else if got.err != nil || got.res.Message != "Renamed" {
				t.Errorf("got %+v %v, want the message of the command", got.res, got.err)
			}
			if ran.Load() != 1 {
				t.Errorf("ran %d times", ran.Load())
			}
		})
	}
}

// A page whose user has a question of it open outlasts a window that stopped watching it for a
// moment, as one that lost the daemon: watched again within the page grace, the yes runs. After
// the grace the page closed, and its question with it.
func TestAQuestionOutlastsAWindowsBreak(t *testing.T) {
	for _, tt := range []struct {
		name  string
		grace time.Duration
		runs  bool
	}{
		{"back within the grace", time.Hour, true},
		{"back after it", time.Millisecond, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t, func(o *plugin.Options) {
				o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
				o.Providers = appActions(t)
				o.PageGrace = tt.grace
			})
			gh := &commandtest.Gh{}
			if err := command.RegisterPullRequest(e.reg, gh, nil); err != nil {
				t.Fatal(err)
			}
			_, linked, w, call := e.frontendCalls()
			linked.Interactive = true
			const target = `{"repo":"owner/repo","number":7}`
			linked.ConfirmationID = call(linked, false, "pr.close", target, nil).Confirmation.ID
			linked.Approved = true
			open, err := e.m.MountedPage(linked)
			if err != nil {
				t.Fatal(err)
			}
			w.cancel()
			for range w.ch {
			}
			if !tt.runs {
				<-open.Done()
			}
			e.openPage("detail", "s-1")
			if !tt.runs {
				call(linked, false, "pr.close", target, plugin.ErrFailedPrecondition)
				return
			}
			call(linked, false, "pr.close", target, nil)
			if open.Err() != nil || len(gh.Requests()) == 0 {
				t.Fatalf("the page ended (%v) or the yes ran nothing (%d)", open.Err(), len(gh.Requests()))
			}
		})
	}
}
