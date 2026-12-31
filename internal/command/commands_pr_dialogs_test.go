package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// newPullRequestDialogs is the pull request commands and dialog.answered over one window in
// front, which does do with each dialog that a caller waits for.
func newPullRequestDialogs(t *testing.T, do func(reg *command.Registry, view string, params map[string]string)) (*command.Registry, chan shownView) {
	t.Helper()
	reg, _ := newPullRequestRegistry(t)
	shown := make(chan shownView, 8)
	window := dialogWindow{shown: shown}
	if do != nil {
		window.do = func(view string, params map[string]string) { do(reg, view, params) }
	}
	waits := windowdialog.New[command.DialogAnswer](&frontWindows{open: []string{"w1"}}, command.DialogWords)
	reg.SetDialogs(command.AppDialogs{Emitter: window, Waits: waits})
	if err := command.RegisterDialogAnswers(reg); err != nil {
		t.Fatal(err)
	}
	return reg, shown
}

// A caller's pr.merge or pr.review with ask opens the app's dialog for the pull request with what
// it gave filled in, and hears the window's run of the action from that dialog.
func TestPullRequestDialogsWithAsk(t *testing.T) {
	const head = "e2e0142e2e0142e2e0142e2e0142e2e0142e2e01"
	tests := []struct {
		name, cmd  string
		args       map[string]string
		run        map[string]string
		wantParams map[string]string
		want       func(t *testing.T, res command.Result)
	}{
		{name: "merge", cmd: "pr.merge",
			args:       map[string]string{"repo": "o/r", "number": "142", "head": head, "method": "rebase"},
			run:        map[string]string{"method": "rebase", "delete-branch": "true"},
			wantParams: map[string]string{"repo": "o/r", "number": "142", "head": head, "method": "rebase"},
			want: func(t *testing.T, res command.Result) {
				if got, ok := res.JSON.(*pageapi.MergeOutcome); !ok || !got.Merged {
					t.Errorf("JSON = %#v, want the merge", res.JSON)
				}
			}},
		{name: "merge when ready", cmd: "pr.merge",
			args:       map[string]string{"repo": "o/r", "number": "142", "delete-branch": "false"},
			run:        map[string]string{"method": "squash", "auto": "true"},
			wantParams: map[string]string{"repo": "o/r", "number": "142", "delete-branch": "false"},
			want: func(t *testing.T, res command.Result) {
				if got, ok := res.JSON.(*pageapi.MergeOutcome); !ok || !got.AutoMerge {
					t.Errorf("JSON = %#v, want auto-merge on", res.JSON)
				}
			}},
		{name: "review", cmd: "pr.review",
			args:       map[string]string{"repo": "o/r", "number": "142", "verdict": "request-changes", "body": "Rename the flag."},
			run:        map[string]string{"verdict": "request-changes", "body": "Rename the flag, please."},
			wantParams: map[string]string{"repo": "o/r", "number": "142", "verdict": "request-changes", "body": "Rename the flag."},
			want: func(t *testing.T, res command.Result) {
				if _, ok := res.JSON.(*pageapi.ReviewOutcome); !ok || !strings.HasPrefix(res.Message, "Requested changes on #142") {
					t.Errorf("res = %#v, want the review", res)
				}
			}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, shown := newPullRequestDialogs(t, func(reg *command.Registry, view string, p map[string]string) {
				if view != tt.cmd {
					panic("the ShowView is " + view)
				}
				args := map[string]string{"repo": p["repo"], "number": p["number"], "head": head, "dialog": p["id"], "window": p["window"]}
				for k, v := range tt.run {
					args[k] = v
				}
				// The dialog asked: the window's run is its yes.
				if _, err := reg.Invoke(context.Background(), theWindow, tt.cmd, args, command.Confirmed(true)); err != nil {
					panic(err)
				}
			})
			res, err := reg.Invoke(t.Context(), pageClick, tt.cmd, tt.args, command.Ask())
			if err != nil {
				t.Fatalf("err = %v", err)
			}
			tt.want(t, res)
			got := <-shown
			for k, v := range tt.wantParams {
				if got.params[k] != v {
					t.Errorf("ShowView %s = %v, want %s=%q", got.name, got.params, k, v)
				}
			}
			for _, k := range []string{"auto", "dialog"} {
				if _, ok := got.params[k]; ok {
					t.Errorf("ShowView = %v, want no %s", got.params, k)
				}
			}
		})
	}
}

// What the dialog cannot take is refused before it opens: it needs the pull request, and a head
// that is a commit.
func TestPullRequestDialogsRefuse(t *testing.T) {
	for _, tt := range []struct {
		name string
		args map[string]string
	}{
		{"no number", map[string]string{"repo": "o/r"}},
		{"no repository", map[string]string{"number": "142"}},
		{"a head that is no commit", map[string]string{"repo": "o/r", "number": "142", "head": "main"}},
	} {
		for _, cmd := range []string{"pr.merge", "pr.review"} {
			t.Run(cmd+": "+tt.name, func(t *testing.T) {
				reg, shown := newPullRequestDialogs(t, nil)
				_, err := reg.Invoke(t.Context(), pageClick, cmd, tt.args, command.Ask())
				if !errors.Is(err, command.ErrInvalidArgs) {
					t.Fatalf("err = %v, want invalid arguments", err)
				}
				select {
				case v := <-shown:
					t.Fatalf("ShowView %v, want none", v)
				default:
				}
			})
		}
	}
}

// Closed after a refusal that it showed, the dialog's caller hears that refusal, as the user's no.
func TestAskClosedAfterARefusal(t *testing.T) {
	env := newDialogEnv(t, func(env dialogEnv, _ string, p map[string]string) {
		// refused names the refusal: one without it is refused, and the caller goes on waiting.
		if err := env.answer(p, "refused", " "); err == nil {
			panic("refused without the refusal was taken")
		}
		_ = env.answer(p, "refused", "a workspace is called shop")
	})
	_, err := env.reg.Invoke(t.Context(), pageClick, "workspace.new", nil, command.Ask())
	if errCode(err) != pageapi.Declined || !strings.Contains(err.Error(), "the user closed the New Workspace dialog after its last try was refused: a workspace is called shop") {
		t.Fatalf("err = %v, want declined with the refusal", err)
	}
}

// A caller's pr.request-review with ask opens the Request a Review dialog for the pull request,
// the login it gave picked already, and hears whom the user asked there; a withdraw has no dialog.
func TestRequestReviewDialog(t *testing.T) {
	t.Run("the user asks two", func(t *testing.T) {
		reg, shown := newPullRequestDialogs(t, func(reg *command.Registry, _ string, p map[string]string) {
			// The dialog asks each with a run of its own, then says whom it asked.
			for _, login := range []string{"ana", "o/platform"} {
				kind := "user"
				if strings.Contains(login, "/") {
					kind = "team"
				}
				if _, err := reg.Invoke(context.Background(), theWindow, "pr.request-review", map[string]string{"repo": p["repo"], "number": p["number"], "login": login, "kind": kind}); err != nil {
					panic(err)
				}
			}
			if _, err := reg.Invoke(context.Background(), theWindow, "dialog.answered", map[string]string{"dialog": p["id"], "window": p["window"], "answer": "done", "value": "ana,o/platform"}); err != nil {
				panic(err)
			}
		})
		res, err := reg.Invoke(t.Context(), pageClick, "pr.request-review", map[string]string{"repo": "o/r", "number": "142", "login": "ana"}, command.Ask())
		if err != nil || res.Message != "the user requested reviews from ana and o/platform on #142 in the Request a Review dialog" {
			t.Fatalf("res = %+v, err = %v", res, err)
		}
		if got := <-shown; got.name != command.ViewPullRequestRequestReview || got.params["repo"] != "o/r" || got.params["number"] != "142" || got.params["login"] != "ana" {
			t.Errorf("ShowView %s %v, want the dialog for o/r#142 with ana picked", got.name, got.params)
		}
	})
	t.Run("a withdraw with ask: refused", func(t *testing.T) {
		reg, shown := newPullRequestDialogs(t, nil)
		_, err := reg.Invoke(t.Context(), pageClick, "pr.request-review", map[string]string{"repo": "o/r", "number": "142", "requested": "false"}, command.Ask())
		if !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "withdraw one without ask") {
			t.Fatalf("err = %v, want the withdraw refused", err)
		}
		select {
		case v := <-shown:
			t.Fatalf("ShowView %v, want none", v)
		default:
		}
	})
}
