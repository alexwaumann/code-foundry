package command_test

import (
	"context"
	"errors"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// pluginBackend is a plugin's program, which no click of the user's started.
var pluginBackend = command.Context{Origin: command.OriginPlugin}

// withHandedQuestion is the dialog env with x.merge, which asks first and has a dialog of its own,
// and x.close, which asks first and has none.
func withHandedQuestion(t *testing.T, do func(env dialogEnv, view string, params map[string]string)) dialogEnv {
	t.Helper()
	env := newDialogEnv(t, do)
	run := func(msg string) func(context.Context, command.Context, command.Args) (command.Result, error) {
		return func(context.Context, command.Context, command.Args) (command.Result, error) {
			return command.Result{Message: msg}, nil
		}
	}
	number := command.ArgSpec{Name: "number", Type: command.String, Required: true}
	if err := errors.Join(
		env.reg.Register(command.Command{Name: "x.merge", Title: "Merge", Category: "Test", Args: []command.ArgSpec{number},
			Confirm: "Merge #{number}?", Dialog: &command.AppDialog{View: "x.merge", Name: "the merge dialog", Shows: "x.get"}, Run: run("merged")}),
		env.reg.Register(command.Command{Name: "x.close", Title: "Close", Category: "Test", Args: []command.ArgSpec{number},
			Confirm: "Close #{number}?", Run: run("closed")}),
	); err != nil {
		t.Fatal(err)
	}
	return env
}

// A question that the caller hands to the user (InDialog: a plugin's confirm "ask") is asked in the
// command's own dialog, filled in with the call, and the caller hears what the user did there, as
// with ask. A command without a dialog asks its question as before, and a yes runs it at once.
func TestAHandedQuestionIsAskedInTheCommandsDialog(t *testing.T) {
	tests := []struct {
		name, cmd string
		opts      []command.InvokeOption
		do        func(env dialogEnv, view string, params map[string]string)
		want      func(t *testing.T, res command.Result, err error)
		shows     bool
	}{
		{name: "merged in the dialog: the dialog's run is the answer", cmd: "x.merge", opts: []command.InvokeOption{command.InDialog()}, shows: true,
			do: func(env dialogEnv, _ string, p map[string]string) {
				args := map[string]string{"number": p["number"], "dialog": p["id"], "window": p["window"]}
				if _, err := env.reg.Invoke(context.Background(), theWindow, "x.merge", args, command.Confirmed(true)); err != nil {
					panic(err)
				}
			},
			want: func(t *testing.T, res command.Result, err error) {
				if err != nil || res.Message != "merged" {
					t.Fatalf("res = %+v, err = %v, want the dialog's merge", res, err)
				}
			}},
		{name: "the dialog closed: declined", cmd: "x.merge", opts: []command.InvokeOption{command.InDialog()}, shows: true,
			do: func(env dialogEnv, _ string, p map[string]string) { _ = env.answer(p, "declined", "") },
			want: func(t *testing.T, _ command.Result, err error) {
				if errCode(err) != pageapi.Declined {
					t.Fatalf("err = %v, want declined", err)
				}
			}},
		{name: "no dialog of its own: its question", cmd: "x.close", opts: []command.InvokeOption{command.InDialog()},
			want: func(t *testing.T, _ command.Result, err error) {
				if ce, ok := errors.AsType[*command.ConfirmError](err); !ok || ce.Message != "Close #142?" {
					t.Fatalf("err = %v, want the question", err)
				}
			}},
		{name: "not handed: its question", cmd: "x.merge",
			want: func(t *testing.T, _ command.Result, err error) {
				if _, ok := errors.AsType[*command.ConfirmError](err); !ok {
					t.Fatalf("err = %v, want the question", err)
				}
			}},
		{name: "a yes: it runs at once", cmd: "x.merge", opts: []command.InvokeOption{command.InDialog(), command.Yes("plugin:hello")},
			want: func(t *testing.T, res command.Result, err error) {
				if err != nil || res.Message != "merged" {
					t.Fatalf("res = %+v, err = %v, want it run", res, err)
				}
			}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env := withHandedQuestion(t, tt.do)
			res, err := env.reg.Invoke(t.Context(), pluginBackend, tt.cmd, map[string]string{"number": "142"}, tt.opts...)
			tt.want(t, res, err)
			select {
			case shown := <-env.shown:
				if !tt.shows {
					t.Fatalf("ShowView %v, want none", shown)
				}
				if shown.name != "x.merge" || shown.params["number"] != "142" || shown.params["id"] == "" {
					t.Errorf("ShowView %v, want the merge dialog for #142, waited for", shown)
				}
			default:
				if tt.shows {
					t.Fatal("no dialog shown")
				}
			}
		})
	}
}

// The plugin that stops while the user has its dialog open closes it, and the app says why.
func TestAHandedQuestionClosesWithItsPlugin(t *testing.T) {
	env := withHandedQuestion(t, nil)
	gone := make(chan struct{})
	ctx := command.WithDialogCaller(t.Context(), command.DialogCaller{Name: "Merge asker", Gone: gone})
	done := make(chan error, 1)
	go func() {
		_, err := env.reg.Invoke(ctx, pluginBackend, "x.merge", map[string]string{"number": "142"}, command.InDialog())
		done <- err
	}()
	shown := <-env.shown
	close(gone)
	if err := <-done; errCode(err) != pageapi.Unavailable {
		t.Fatalf("err = %v, want unavailable", err)
	}
	if closed := <-env.shown; closed.name != command.ViewDialogClose || closed.params["id"] != shown.params["id"] || closed.params["said"] != "Merge asker stopped, so its question closed." {
		t.Fatalf("ShowView %v, want the dialog closed with why", closed)
	}
}
