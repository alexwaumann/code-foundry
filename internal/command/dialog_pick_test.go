package command_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// pickEnv is thread.goto, pr.goto and file.goto over one window in front, which does do with
// each picker that a caller waits for. Thread s1 is "fix login" with a checkout at /w/shop and a
// workspace folder at /w/store; the daemon knows acme/shop#12 as Acme/Shop's "Retry the upload",
// and cannot read any other pull request.
func newPickEnv(t *testing.T, do func(env dialogEnv, view string, params map[string]string)) dialogEnv {
	t.Helper()
	env := dialogEnv{reg: newRegistry(), windows: &frontWindows{open: []string{"w1"}}, shown: make(chan shownView, 8)}
	env.dialogs = windowdialog.New[command.DialogAnswer](env.windows, command.DialogWords)
	window := dialogWindow{shown: env.shown}
	if do != nil {
		window.do = func(view string, params map[string]string) { do(env, view, params) }
	}
	env.emitter = window
	env.reg.SetDialogs(command.AppDialogs{Emitter: window, Waits: env.dialogs})
	threads := &commandtest.Thread{
		Others: []*v1.Thread{{Id: "s1", Name: "fix login"}},
		CheckoutsResp: &command.ThreadCheckoutsResult{
			Checkouts:    []*v1.ThreadCheckout{{Path: "/w/shop"}},
			WorkspaceDir: "/w/store",
		},
		GetErrs: map[string]error{"s-gone": errors.New("no thread s-gone")},
	}
	// GitHub is out of reach: what the daemon has no record of cannot be read.
	records := &commandtest.PullRequestRecords{PRs: map[string]*v1.PullRequest{"acme/shop#12": {RepoSlug: "Acme/Shop", Number: 12, Title: "Retry the upload"}}, Err: errors.New("github: connection refused")}
	if err := errors.Join(
		command.RegisterView(env.reg, command.ViewDeps{Emitter: window, Thread: threads, PullRequestRecords: records, Checkouts: threads}),
		command.RegisterDialogAnswers(env.reg),
	); err != nil {
		t.Fatal(err)
	}
	return env
}

// picks answers the picker with value.
func picks(value string) func(env dialogEnv, _ string, p map[string]string) {
	return func(env dialogEnv, _ string, p map[string]string) { _ = env.answer(p, "done", value) }
}

// A caller that picks gets what the user picked, as the daemon has it, and nothing opens: the
// window shows the go-to page as a picker, and its answer is the row's name.
func TestPickAnswersWithWhatTheUserPicked(t *testing.T) {
	tests := []struct {
		cmd, view, value string
		want             any
	}{
		{"thread.goto", command.ViewThreadGoto, "s1", pageapi.ThreadGotoResult{Thread: &pageapi.PickedThread{ID: "s1", Name: "fix login"}}},
		{"pr.goto", command.ViewPullRequestGoto, "acme/shop#12", pageapi.PullRequestGotoResult{PullRequest: &pageapi.PickedPullRequest{Repo: "Acme/Shop", Number: 12, Title: "Retry the upload"}}},
		// The user did pick: a pull request that the daemon cannot read is answered without its title.
		{"pr.goto", command.ViewPullRequestGoto, "acme/shop#13", pageapi.PullRequestGotoResult{PullRequest: &pageapi.PickedPullRequest{Repo: "acme/shop", Number: 13}}},
		{"file.goto", command.ViewFileGoto, "/w/shop/src/app.go", pageapi.FileGotoResult{File: &pageapi.PickedFile{Path: "/w/shop/src/app.go", Worktree: "/w/shop"}}},
		{"file.goto", command.ViewFileGoto, "/w/store/notes.md", pageapi.FileGotoResult{File: &pageapi.PickedFile{Path: "/w/store/notes.md", Worktree: "/w/store"}}},
	}
	for _, tt := range tests {
		for who, ctx := range map[string]command.Context{"a page's click": pageClick, "the user's terminal": ownTerminal} {
			if ctx.ActiveThreadID == "" && tt.cmd == "file.goto" {
				continue // TestWhoMayPick
			}
			t.Run(tt.cmd+" "+tt.value+" for "+who, func(t *testing.T) {
				env := newPickEnv(t, picks(tt.value))
				res, err := env.reg.Invoke(t.Context(), ctx, tt.cmd, nil, command.Pick())
				if err != nil {
					t.Fatal(err)
				}
				if !equalJSON(res.JSON, tt.want) {
					t.Fatalf("JSON = %#v, want %#v", res.JSON, tt.want)
				}
				shown := <-env.shown
				if shown.name != tt.view || shown.params["pick"] != "true" || shown.params["id"] == "" {
					t.Errorf("ShowView = %v, want %s as a picker", shown, tt.view)
				}
				if tt.cmd == "file.goto" && shown.params["thread"] != "s1" {
					t.Errorf("ShowView = %v, want the caller's thread", shown)
				}
			})
		}
	}
}

func equalJSON(a, b any) bool {
	switch a := a.(type) {
	case pageapi.ThreadGotoResult:
		b, ok := b.(pageapi.ThreadGotoResult)
		return ok && a.Windows == b.Windows && (a.Thread == nil) == (b.Thread == nil) && (a.Thread == nil || *a.Thread == *b.Thread)
	case pageapi.PullRequestGotoResult:
		b, ok := b.(pageapi.PullRequestGotoResult)
		return ok && a.Windows == b.Windows && (a.PullRequest == nil) == (b.PullRequest == nil) && (a.PullRequest == nil || *a.PullRequest == *b.PullRequest)
	case pageapi.FileGotoResult:
		b, ok := b.(pageapi.FileGotoResult)
		return ok && a.Windows == b.Windows && (a.File == nil) == (b.File == nil) && (a.File == nil || *a.File == *b.File)
	}
	return false
}

// What the window answers is checked against the daemon's own records: a row that they do not
// have fails the caller.
func TestPickRefusesWhatTheDaemonDoesNotHave(t *testing.T) {
	tests := []struct{ cmd, value, want string }{
		{"thread.goto", "s-gone", "no thread s-gone"},
		{"pr.goto", "acme-shop", "owner/name#number"},
		{"pr.goto", "acme shop#12", "owner/name#number"},
		{"file.goto", "src/app.go", "absolute path"},
		{"file.goto", "/etc/hosts", "is in none of the thread's checkouts"},
		{"file.goto", "/w/shopping/a.go", "is in none of the thread's checkouts"},
	}
	for _, tt := range tests {
		t.Run(tt.cmd+" "+tt.value, func(t *testing.T) {
			env := newPickEnv(t, picks(tt.value))
			_, err := env.reg.Invoke(t.Context(), pageClick, tt.cmd, nil, command.Pick())
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("err = %v, want %q", err, tt.want)
			}
		})
	}
}

// Who may pick: the user's own terminal, and a page or a plugin's view after a click. The window
// opens the page itself, a thread reads the list; pick with ask or yes, by text, on a command
// without a picker, and file.goto with no thread are refused. Nothing is shown for any of them.
func TestWhoMayPick(t *testing.T) {
	env := newPickEnv(t, nil)
	refused := []struct {
		name string
		ctx  command.Context
		cmd  string
		args map[string]string
		opts []command.InvokeOption
		code pageapi.ErrorCode
		is   error
		want string
	}{
		{name: "the window", ctx: theWindow, cmd: "thread.goto", is: command.ErrInvalidArgs, want: "leave out pick"},
		{name: "a thread", ctx: command.Context{}.ByAgent("s1"), cmd: "thread.goto", code: pageapi.Unavailable, want: "read the list"},
		{name: "a page without a click", ctx: command.Context{Origin: command.OriginPage, ActiveThreadID: "s1"}, cmd: "pr.goto", code: pageapi.Gesture},
		{name: "a plugin's process", ctx: command.Context{Origin: command.OriginPlugin}, cmd: "pr.goto", code: pageapi.Gesture},
		{name: "a caller that does not say who it is", ctx: command.Context{Origin: command.OriginUnknown}, cmd: "pr.goto", code: pageapi.Unavailable},
		{name: "pick with ask", ctx: ownTerminal, cmd: "pr.goto", opts: []command.InvokeOption{command.Ask()}, is: command.ErrInvalidArgs, want: "pass one"},
		{name: "pick with yes", ctx: ownTerminal, cmd: "pr.goto", opts: []command.InvokeOption{command.Yes("me")}, is: command.ErrInvalidArgs, want: "leave out yes"},
		{name: "a command without a picker", ctx: ownTerminal, cmd: "pr.open", is: command.ErrInvalidArgs, want: "has no picker"},
		{name: "by text", ctx: ownTerminal, cmd: "thread.goto", args: map[string]string{"text": "true"}, is: command.ErrInvalidArgs, want: "picks by name"},
		{name: "file.goto with no thread", ctx: ownTerminal, cmd: "file.goto", code: pageapi.Unavailable, want: "no thread's checkouts"},
	}
	for _, tt := range refused {
		t.Run(tt.name, func(t *testing.T) {
			_, err := env.reg.Invoke(t.Context(), tt.ctx, tt.cmd, tt.args, append(tt.opts, command.Pick())...)
			if err == nil || tt.code != "" && errCode(err) != tt.code || tt.is != nil && !errors.Is(err, tt.is) || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("err = %v, want %s%v %q", err, tt.code, tt.is, tt.want)
			}
			if len(env.shown) != 0 {
				t.Fatalf("a picker was shown: %v", <-env.shown)
			}
		})
	}
	// ask on a command whose dialog is a picker says to pass pick.
	if _, err := env.reg.Invoke(t.Context(), ownTerminal, "pr.goto", nil, command.Ask()); !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "pass pick") {
		t.Fatalf("ask: %v, want pass pick", err)
	}
}

// Without pick the go-to pages open as before, and say in how many windows.
func TestWithoutPickTheGotosOpen(t *testing.T) {
	env := newPickEnv(t, nil)
	for cmd, want := range map[string]any{"thread.goto": pageapi.ThreadGotoResult{Windows: 1}, "pr.goto": pageapi.PullRequestGotoResult{Windows: 1}, "file.goto": pageapi.FileGotoResult{Windows: 1}} {
		res, err := env.reg.Invoke(t.Context(), pageClick, cmd, nil)
		if err != nil || !equalJSON(res.JSON, want) {
			t.Errorf("%s: %#v, %v, want %#v", cmd, res.JSON, err, want)
		}
		if shown := <-env.shown; shown.params["pick"] != "" {
			t.Errorf("%s: ShowView %v, want no picker", cmd, shown)
		}
	}
}

// A page that changed while the user was picking is told nothing: the pick is checked again at
// the answer, and the picker closes, as a Guarded dialog does.
func TestAPickIsCheckedAtTheAnswer(t *testing.T) {
	env := newPickEnv(t, nil)
	changed := make(chan struct{})
	still := func() error {
		select {
		case <-changed:
			return errors.New("edited")
		default:
			return nil
		}
	}
	ctx := command.WithDialogCaller(t.Context(), command.DialogCaller{Name: `Page "a.html"`, Still: still})
	done := make(chan error, 1)
	go func() {
		_, err := env.reg.Invoke(ctx, pageClick, "thread.goto", nil, command.Pick())
		done <- err
	}()
	shown := <-env.shown
	if shown.params["caller"] != `Page "a.html"` {
		t.Errorf("params %v, want the page that picks named", shown.params)
	}
	close(changed)
	if err := env.answer(shown.params, "done", "s1"); errCode(err) != pageapi.Unavailable {
		t.Fatalf("the window's answer: %v, want refused", err)
	}
	err := <-done
	if errCode(err) != pageapi.Unavailable || !strings.Contains(err.Error(), "before the user picked, so it was told nothing") {
		t.Fatalf("the page's call: %v, want refused", err)
	}
	var closes int
	for len(env.shown) > 0 {
		if (<-env.shown).name == command.ViewDialogClose {
			closes++
		}
	}
	if closes != 1 {
		t.Errorf("%d dialog.close, want the picker closed", closes)
	}
}

// The user who closes the picker declines; one who takes their time is waited for, and their
// late pick is what the caller hears.
func TestPickEndings(t *testing.T) {
	env := newPickEnv(t, func(env dialogEnv, _ string, p map[string]string) { _ = env.answer(p, "declined", "") })
	if _, err := env.reg.Invoke(t.Context(), ownTerminal, "pr.goto", nil, command.Pick()); errCode(err) != pageapi.Declined || !strings.Contains(err.Error(), "the Go to Pull Request picker") {
		t.Fatalf("closed: %v, want declined", err)
	}
	env = newPickEnv(t, nil)
	done := make(chan error, 1)
	go func() {
		_, err := env.reg.Invoke(t.Context(), pageClick, "thread.goto", nil, command.Pick())
		done <- err
	}()
	shown := <-env.shown
	select {
	case err := <-done:
		t.Fatalf("the call ended before the user picked: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	if err := env.answer(shown.params, "done", "s1"); err != nil {
		t.Fatalf("the late pick: %v", err)
	}
	if err := <-done; err != nil {
		t.Fatalf("the caller of the late pick: %v", err)
	}
}

// A user who has the palette open keeps it: the caller hears too-many, and may pick again later.
func TestAPickWhileTheUserHasThePaletteOpen(t *testing.T) {
	env := newPickEnv(t, func(env dialogEnv, _ string, p map[string]string) { _ = env.answer(p, "busy", "") })
	_, err := env.reg.Invoke(t.Context(), ownTerminal, "thread.goto", nil, command.Pick())
	if errCode(err) != pageapi.TooMany || !strings.Contains(err.Error(), "the user has the palette open") {
		t.Fatalf("err = %v, want too-many", err)
	}
}
