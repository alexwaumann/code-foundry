package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// newPickerEnv is picker.show over the windows open, the first in front, which do with each pick.
func newPickerEnv(t *testing.T, do func(env dialogEnv, params map[string]string), windows ...string) dialogEnv {
	t.Helper()
	env := dialogEnv{reg: newRegistry(), windows: &frontWindows{open: windows}, shown: make(chan shownView, 8)}
	env.dialogs = windowdialog.New[command.DialogAnswer](env.windows, command.DialogWords)
	window := dialogWindow{shown: env.shown}
	if do != nil {
		window.do = func(view string, params map[string]string) {
			if view == command.ViewPickerShow {
				do(env, params)
			}
		}
	}
	env.emitter = window
	env.reg.SetDialogs(command.AppDialogs{Emitter: window, Waits: env.dialogs})
	if err := errors.Join(command.RegisterDialogAnswers(env.reg), command.RegisterPickerShow(env.reg)); err != nil {
		t.Fatal(err)
	}
	return env
}

// branches are a pick's rows: two groups, and a row that cannot be picked now.
var branches = `[{"id":"main","name":"main","icon":"git-branch","detail":"2 days ago","group":"Local"},` +
	`{"id":"fix","name":"fix-login","group":"Local","disabled":"checked out in another worktree"},` +
	`{"id":"origin/main","name":"origin/main","group":"Remote"}]`

// pageCall is a plugin's page's call after the user's click; backendCall its backend's.
var (
	pageCall    = command.Context{Origin: command.OriginPlugin, AfterClick: true}
	backendCall = command.Context{Origin: command.OriginPlugin}
)

// pickFrom is plugin Notes's call of picker.show from its page, or from its backend while forUser
// is not nil.
func (env dialogEnv) pickFrom(ctx context.Context, uctx command.Context, backend bool, forUser <-chan struct{}, items string) (pageapi.PickerResult, error) {
	ctx = command.PluginDialogCaller(ctx, "notes", "Notes", nil, backend)
	if forUser != nil {
		ctx = command.ForUserRun(ctx, forUser)
	}
	res, err := env.reg.Invoke(ctx, uctx, "picker.show", map[string]string{"title": "Check out a branch", "placeholder": "Branch name", "items": items})
	var out pageapi.PickerResult
	if err == nil {
		js, jerr := res.EncodeJSON()
		if jerr != nil || json.Unmarshal([]byte(js), &out) != nil {
			return out, fmt.Errorf("result %q: %w", js, jerr)
		}
	}
	return out, err
}

// The answer is a dialog's result: the id of the row that the user picked, or how they closed the
// palette, which is no error. A row that cannot be picked, or that the pick does not have, is no
// answer, and a window that could not show the pick says why.
func TestAPickAnswersWithTheRow(t *testing.T) {
	picked := func(item string) pageapi.PickerResult {
		return pageapi.PickerResult{Status: pageapi.DialogResolved, Data: &pageapi.PickerChoice{Item: item}}
	}
	closed := func(reason pageapi.DialogCancelReason) pageapi.PickerResult {
		return pageapi.PickerResult{Status: pageapi.DialogCancelled, Reason: reason}
	}
	tests := []struct {
		name, answer, value string
		want                pageapi.PickerResult
		err                 string
	}{
		{"picked", "done", "origin/main", picked("origin/main"), ""},
		{"closed with Escape", "declined", "escape", closed(pageapi.CancelledByEscape), ""},
		{"closed with a click outside", "declined", "outside", closed(pageapi.CancelledOutside), ""},
		{"closed, the window says not how", "declined", "", closed(pageapi.CancelledByClose), ""},
		{"not shown", "declined", "the palette is open", pageapi.PickerResult{}, "the palette is open"},
		{"not the user's close", "declined", "aborted", pageapi.PickerResult{}, "aborted"},
		{"greyed", "done", "fix", pageapi.PickerResult{}, "cannot be picked now: checked out in another worktree"},
		{"not a row", "done", "dev", pageapi.PickerResult{}, `no row "dev"`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env := newPickerEnv(t, func(env dialogEnv, p map[string]string) { _ = env.answer(p, tt.answer, tt.value) }, "w1")
			got, err := env.pickFrom(t.Context(), pageCall, false, nil, branches)
			if tt.err == "" && (err != nil || !reflect.DeepEqual(got, tt.want)) || tt.err != "" && (err == nil || !strings.Contains(err.Error(), tt.err)) {
				t.Fatalf("picker.show = %+v, %v; want %+v, %q", got, err, tt.want, tt.err)
			}
			shown := <-env.shown
			var items []pageapi.PickerItem
			if shown.name != command.ViewPickerShow || shown.params["window"] != "w1" || shown.params["title"] != "Check out a branch" ||
				shown.params["placeholder"] != "Branch name" || shown.params["caller"] != "Notes" ||
				json.Unmarshal([]byte(shown.params["items"]), &items) != nil || len(items) != 3 || items[1].Disabled == "" || items[0].Icon != "git-branch" {
				t.Errorf("shown %s %v", shown.name, shown.params)
			}
		})
	}
}

// A pick answers the user and never comes up by itself: a page's after the user's click, a
// backend's while one of its commands runs for the user. Nobody else shows one.
func TestOnlyTheUsersPluginPicks(t *testing.T) {
	running := make(chan struct{})
	tests := []struct {
		name    string
		uctx    command.Context
		backend bool
		forUser <-chan struct{}
		want    pageapi.ErrorCode
	}{
		{"a page after a click", pageCall, false, nil, ""},
		{"a page without one", backendCall, false, nil, pageapi.Gesture},
		{"a backend while its command runs for the user", backendCall, true, running, ""},
		{"a backend by itself", backendCall, true, nil, pageapi.Gesture},
		{"a thread", command.Context{Origin: command.OriginPlugin, Agent: true, AfterClick: true}, false, nil, pageapi.NotApplicable},
		{"an HTML page", command.Context{Origin: command.OriginPage, AfterClick: true}, false, nil, pageapi.NotApplicable},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env := newPickerEnv(t, func(env dialogEnv, p map[string]string) { _ = env.answer(p, "done", "main") }, "w1")
			got, err := env.pickFrom(t.Context(), tt.uctx, tt.backend, tt.forUser, branches)
			if code := errCode(err); code != tt.want || tt.want == "" && (got.Data == nil || got.Data.Item != "main") {
				t.Fatalf("picker.show = %+v, %v (%s); want %q", got, err, code, tt.want)
			}
			if tt.want != "" {
				select {
				case v := <-env.shown:
					t.Errorf("shown %s for a call that was refused", v.name)
				default:
				}
			}
		})
	}
}

// Nothing waits: with no window open, or the palette open in the one in front, the pick is
// refused at once.
func TestAPickDoesNotWait(t *testing.T) {
	t.Run("no window", func(t *testing.T) {
		env := newPickerEnv(t, nil)
		if _, err := env.pickFrom(t.Context(), pageCall, false, nil, branches); errCode(err) != pageapi.Unavailable {
			t.Fatalf("picker.show = %v, want unavailable", err)
		}
	})
	t.Run("the palette open", func(t *testing.T) {
		env := newPickerEnv(t, func(env dialogEnv, p map[string]string) { _ = env.answer(p, "busy", "") }, "w1")
		if _, err := env.pickFrom(t.Context(), pageCall, false, nil, branches); errCode(err) != pageapi.TooMany || !strings.Contains(err.Error(), "palette open") {
			t.Fatalf("picker.show = %v, want too-many for the palette", err)
		}
	})
}

// A backend's pick closes with the command it answers for the user, as a page's with the call.
func TestAPickClosesWithItsCommand(t *testing.T) {
	env := newPickerEnv(t, nil, "w1")
	running := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		_, err := env.pickFrom(t.Context(), backendCall, true, running, branches)
		done <- err
	}()
	shown := <-env.shown
	close(running)
	closed := <-env.shown
	if closed.name != command.ViewDialogClose || closed.params["id"] != shown.params["id"] || closed.params["said"] != "" {
		t.Fatalf("closed with %s %v", closed.name, closed.params)
	}
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("picker.show answered after its command ended")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("picker.show did not end with its command")
	}
}

// What the user reads is checked: one line each, of a length the palette shows, nothing they
// would not see, and a few hundred rows at most.
func TestAPicksRowsAreChecked(t *testing.T) {
	many := make([]string, 501)
	for i := range many {
		many[i] = fmt.Sprintf(`{"id":"b%d","name":"branch %d"}`, i, i)
	}
	tests := []struct{ name, items, want string }{
		{"no rows", `[]`, "at least one row"},
		{"too many", "[" + strings.Join(many, ",") + "]", "at most 500 rows, and this one has 501"},
		{"one id twice", `[{"id":"a","name":"A"},{"id":"a","name":"B"}]`, `two rows have the id "a"`},
		{"no name", `[{"id":"a","name":" "}]`, `row "a": its name is needed`},
		{"two lines", `[{"id":"a","name":"A","detail":"one\ntwo"}]`, `row "a": its detail is one line`},
		{"a hidden character", `[{"id":"a","name":"A\u202eB"}]`, "would not see"},
		{"an icon that is no name", `[{"id":"a","name":"A","icon":"Git Branch"}]`, "kebab name"},
		{"a field it does not have", `[{"id":"a","name":"A","color":"red"}]`, "unknown field"},
		{"not a list", `{"id":"a"}`, "JSON list"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env := newPickerEnv(t, nil, "w1")
			if _, err := env.pickFrom(t.Context(), pageCall, false, nil, tt.items); err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("picker.show = %v, want %q", err, tt.want)
			}
		})
	}
	// 500 rows are a pick.
	env := newPickerEnv(t, func(env dialogEnv, p map[string]string) { _ = env.answer(p, "done", "b499") }, "w1")
	if got, err := env.pickFrom(t.Context(), pageCall, false, nil, "["+strings.Join(many[:500], ",")+"]"); err != nil || got.Data == nil || got.Data.Item != "b499" {
		t.Fatalf("500 rows: %+v, %v", got, err)
	}
}
