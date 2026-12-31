package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

type questionEnv struct {
	reg       *command.Registry
	windows   *frontWindows
	questions *command.Questions
	shown     chan shownView
}

func newQuestionEnv(t *testing.T, windows ...string) questionEnv {
	t.Helper()
	env := questionEnv{reg: newRegistry(), windows: &frontWindows{open: windows}, shown: make(chan shownView, 16)}
	env.questions = command.NewQuestions(env.windows)
	env.reg.SetDialogs(command.AppDialogs{Emitter: dialogWindow{shown: env.shown}, Questions: env.questions})
	if err := errors.Join(command.RegisterDialogAnswers(env.reg), command.RegisterDialogShow(env.reg)); err != nil {
		t.Fatal(err)
	}
	return env
}

// open makes windows the open ones, the first in front.
func (env questionEnv) open(windows ...string) {
	env.windows.mu.Lock()
	env.windows.open = windows
	env.windows.mu.Unlock()
	env.questions.Changed()
}

// pluginCall is a plugin's call, its backend's or its page's.
var pluginCall = command.Context{Origin: command.OriginPlugin}

type questionAsked struct {
	res command.Result
	err error
}

var saveOrDiscard = `[{"id":"discard","label":"Discard","destructive":true},{"id":"save","label":"Save"}]`

// ask is the dialog.show of a page of plugin, answered on the channel; gone, when not nil, is the
// page going.
func (env questionEnv) ask(plugin string, gone <-chan struct{}) chan questionAsked {
	return env.askFrom(plugin, gone, false)
}

// askFrom is ask, from the plugin's backend when backend is true.
func (env questionEnv) askFrom(plugin string, gone <-chan struct{}, backend bool) chan questionAsked {
	out := make(chan questionAsked, 1)
	ctx := command.WithDialogCaller(context.Background(), command.DialogCaller{Gone: gone})
	ctx = command.PluginDialogCaller(ctx, plugin, strings.ToUpper(plugin[:1])+plugin[1:], nil, backend)
	go func() {
		res, err := env.reg.Invoke(ctx, pluginCall, "dialog.show", map[string]string{
			"title": "Save the notes?", "text": "They are **not** saved yet.", "buttons": saveOrDiscard,
		})
		out <- questionAsked{res, err}
	}()
	return out
}

func (env questionEnv) next(t *testing.T) shownView {
	t.Helper()
	select {
	case v := <-env.shown:
		return v
	case <-time.After(5 * time.Second):
		t.Fatal("no ShowView")
		return shownView{}
	}
}

func (env questionEnv) none(t *testing.T) {
	t.Helper()
	select {
	case v := <-env.shown:
		t.Fatalf("unexpected ShowView %s %v", v.name, v.params)
	case <-time.After(50 * time.Millisecond):
	}
}

func (env questionEnv) answer(v shownView, window, answer, value string) error {
	_, err := env.reg.Invoke(context.Background(), theWindow, "dialog.answered",
		map[string]string{"dialog": v.params["id"], "window": window, "answer": answer, "value": value})
	return err
}

func result(t *testing.T, c chan questionAsked) (pageapi.DialogShowResult, error) {
	t.Helper()
	select {
	case a := <-c:
		var out pageapi.DialogShowResult
		if a.err == nil {
			js, err := a.res.EncodeJSON()
			if err != nil || json.Unmarshal([]byte(js), &out) != nil {
				t.Fatalf("result %q: %v", js, err)
			}
		}
		return out, a.err
	case <-time.After(5 * time.Second):
		t.Fatal("dialog.show did not end")
		return pageapi.DialogShowResult{}, nil
	}
}

func pending(t *testing.T, c chan questionAsked) {
	t.Helper()
	select {
	case a := <-c:
		t.Fatalf("dialog.show ended: %v %v", a.res, a.err)
	case <-time.After(50 * time.Millisecond):
	}
}

// The answer is the id of the button the user pressed, or that they closed the question, which
// is no error. Only the question's own ids, and only from the window that shows it.
func TestAQuestionAnswersWithTheButton(t *testing.T) {
	for _, tc := range []struct {
		name, answer, value string
		want                pageapi.DialogShowResult
	}{
		{"pressed", "done", "save", pageapi.DialogShowResult{Button: "save"}},
		{"destructive", "done", "discard", pageapi.DialogShowResult{Button: "discard"}},
		{"closed", "declined", "", pageapi.DialogShowResult{Closed: true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := newQuestionEnv(t, "w1")
			c := env.ask("notes", nil)
			v := env.next(t)
			if v.name != command.ViewDialogShow || v.params["window"] != "w1" || v.params["title"] != "Save the notes?" || v.params["text"] != "They are **not** saved yet." {
				t.Fatalf("shown %s %v", v.name, v.params)
			}
			var buttons []pageapi.DialogButton
			if err := json.Unmarshal([]byte(v.params["buttons"]), &buttons); err != nil || len(buttons) != 2 || !buttons[0].Destructive {
				t.Fatalf("buttons %q: %v", v.params["buttons"], err)
			}
			if err := env.answer(v, "w1", "done", "publish"); err == nil {
				t.Fatal("an id the question does not have was taken")
			}
			if err := env.answer(v, "w2", tc.answer, tc.value); err == nil {
				t.Fatal("another window's answer was taken")
			}
			pending(t, c)
			if err := env.answer(v, "w1", tc.answer, tc.value); err != nil {
				t.Fatal(err)
			}
			got, err := result(t, c)
			if err != nil || got != tc.want {
				t.Fatalf("got %+v, %v; want %+v", got, err, tc.want)
			}
			if err := env.answer(v, "w1", tc.answer, tc.value); err == nil {
				t.Fatal("a second answer was taken")
			}
		})
	}
}

// With no window open a question waits for one, as long as it takes.
func TestAQuestionWaitsForAWindow(t *testing.T) {
	env := newQuestionEnv(t)
	c := env.ask("notes", nil)
	env.none(t)
	pending(t, c)
	env.open("w2")
	v := env.next(t)
	if v.params["window"] != "w2" {
		t.Fatalf("shown in %q", v.params["window"])
	}
	if err := env.answer(v, "w2", "done", "save"); err != nil {
		t.Fatal(err)
	}
	if got, err := result(t, c); err != nil || got.Button != "save" {
		t.Fatalf("got %+v, %v", got, err)
	}
}

// The questions go out one at a time, the oldest first, and a plugin has one open at a time.
func TestQuestionsGoOutOneAtATime(t *testing.T) {
	env := newQuestionEnv(t, "w1")
	first := env.ask("notes", nil)
	v := env.next(t)
	again := env.ask("notes", nil)
	if _, err := result(t, again); errCode(err) != pageapi.TooMany {
		t.Fatalf("a second question of the same plugin: %v", err)
	}
	second := env.ask("releases", nil)
	env.none(t)
	if err := env.answer(v, "w1", "declined", ""); err != nil {
		t.Fatal(err)
	}
	if got, err := result(t, first); err != nil || !got.Closed {
		t.Fatalf("got %+v, %v", got, err)
	}
	w := env.next(t)
	if w.params["id"] == v.params["id"] {
		t.Fatal("the next question has the first one's id")
	}
	pending(t, second)
	if err := env.answer(w, "w1", "done", "save"); err != nil {
		t.Fatal(err)
	}
	if got, err := result(t, second); err != nil || got.Button != "save" {
		t.Fatalf("got %+v, %v", got, err)
	}
}

// A question whose window goes is first in line again, and goes to the next window to open.
func TestAQuestionGoesBackInLineWithItsWindow(t *testing.T) {
	env := newQuestionEnv(t, "w1")
	c := env.ask("notes", nil)
	v := env.next(t)
	env.open()
	if gone := env.next(t); gone.name != command.ViewDialogClose || gone.params["id"] != v.params["id"] || gone.params["said"] != "" {
		t.Fatalf("closed with %s %v", gone.name, gone.params)
	}
	pending(t, c)
	env.open("w2")
	w := env.next(t)
	if w.name != command.ViewDialogShow || w.params["window"] != "w2" {
		t.Fatalf("shown %s %v", w.name, w.params)
	}
	if err := env.answer(v, "w1", "done", "save"); err == nil {
		t.Fatal("the gone window's answer was taken")
	}
	if err := env.answer(w, "w2", "done", "save"); err != nil {
		t.Fatal(err)
	}
	if got, err := result(t, c); err != nil || got.Button != "save" {
		t.Fatalf("got %+v, %v", got, err)
	}
}

// A plugin that stops takes its question back: the window says so only if it showed it.
func TestAQuestionGoesWithItsPlugin(t *testing.T) {
	env := newQuestionEnv(t, "w1")
	stopped := make(chan struct{})
	c := env.ask("notes", stopped)
	v := env.next(t)
	waiting := make(chan struct{})
	later := env.ask("releases", waiting)
	close(stopped)
	if _, err := result(t, c); err == nil {
		t.Fatal("a question whose plugin stopped was answered")
	}
	if gone := env.next(t); gone.name != command.ViewDialogClose || gone.params["id"] != v.params["id"] || gone.params["said"] != "Notes stopped, so its question closed." {
		t.Fatalf("closed with %s %v", gone.name, gone.params)
	}
	w := env.next(t)
	if w.name != command.ViewDialogShow {
		t.Fatalf("the next question: %s %v", w.name, w.params)
	}
	// One that waits in line and was never shown goes without a word.
	close(waiting)
	if _, err := result(t, later); err == nil {
		t.Fatal("answered")
	}
	if gone := env.next(t); gone.name != command.ViewDialogClose || gone.params["id"] != w.params["id"] {
		t.Fatalf("closed with %s %v", gone.name, gone.params)
	}
	queued := make(chan struct{})
	env.open()
	never := env.ask("notes", queued)
	close(queued)
	if _, err := result(t, never); err == nil {
		t.Fatal("answered")
	}
	env.none(t)
}

// Only a plugin asks, its backend or its own page: not an HTML page, a thread, or the CLI.
func TestOnlyAPluginAsksAQuestion(t *testing.T) {
	env := newQuestionEnv(t, "w1")
	args := map[string]string{"title": "Save?", "buttons": saveOrDiscard}
	for name, uctx := range map[string]command.Context{
		"html page": pageClick,
		"thread":    {Origin: command.OriginPlugin, Agent: true},
		"cli":       ownTerminal,
		"window":    theWindow,
	} {
		if _, err := env.reg.Invoke(context.Background(), uctx, "dialog.show", args); errCode(err) != pageapi.Unavailable {
			t.Errorf("%s: %v", name, err)
		}
	}
	env.none(t)
}

// What the question shows is held to what the user can read, like other callers' text.
func TestAQuestionsTextIsChecked(t *testing.T) {
	env := newQuestionEnv(t, "w1")
	for name, args := range map[string]map[string]string{
		"no title":        {"title": " ", "buttons": saveOrDiscard},
		"two lines":       {"title": "Save?\nNow", "buttons": saveOrDiscard},
		"long title":      {"title": strings.Repeat("a", 81), "buttons": saveOrDiscard},
		"bidi title":      {"title": "Save\u202e?", "buttons": saveOrDiscard},
		"control text":    {"title": "Save?", "text": "a\u0007b", "buttons": saveOrDiscard},
		"long text":       {"title": "Save?", "text": strings.Repeat("a", 2001), "buttons": saveOrDiscard},
		"no buttons":      {"title": "Save?", "buttons": `[]`},
		"four buttons":    {"title": "Save?", "buttons": `[{"id":"a","label":"A"},{"id":"b","label":"B"},{"id":"c","label":"C"},{"id":"d","label":"D"}]`},
		"same id":         {"title": "Save?", "buttons": `[{"id":"a","label":"A"},{"id":"a","label":"B"}]`},
		"bad id":          {"title": "Save?", "buttons": `[{"id":"a b","label":"A"}]`},
		"no label":        {"title": "Save?", "buttons": `[{"id":"a","label":" "}]`},
		"long label":      {"title": "Save?", "buttons": `[{"id":"a","label":"` + strings.Repeat("a", 41) + `"}]`},
		"bidi label":      {"title": "Save?", "buttons": `[{"id":"a","label":"Sa\u2066ve"}]`},
		"unknown member":  {"title": "Save?", "buttons": `[{"id":"a","label":"A","url":"x"}]`},
		"not a list":      {"title": "Save?", "buttons": `{"id":"a","label":"A"}`},
		"trailing member": {"title": "Save?", "buttons": `[{"id":"a","label":"A"}] []`},
	} {
		if _, err := env.reg.Invoke(context.Background(), pluginCall, "dialog.show", args); err == nil {
			t.Errorf("%s: taken", name)
		}
	}
	env.none(t)
}

// Closing a question means no. A backend that asks again within the minute after is refused, and a
// refused call does not move the minute on: a plugin that asks after every answer leaves the user
// the time to turn it off. Its page, which only the user's click lets ask, is not held back, nor
// is a backend after a button, and the user's run of one of its commands ends the minute.
func TestAClosedQuestionHoldsTheBackendBackAMinute(t *testing.T) {
	env := newQuestionEnv(t, "w1")
	now := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	command.SetQuestionsClock(env.questions, func() time.Time { return now })
	closeIt := func(c chan questionAsked) {
		t.Helper()
		if err := env.answer(env.next(t), "w1", "declined", ""); err != nil {
			t.Fatal(err)
		}
		if got, err := result(t, c); err != nil || !got.Closed {
			t.Fatalf("closed: %+v %v", got, err)
		}
	}
	refused := func() {
		t.Helper()
		_, err := result(t, env.askFrom("notes", nil, true))
		if code := pageapi.CodeOf(err); code != pageapi.Unavailable || !strings.Contains(err.Error(), "closed Notes's last question a moment ago") {
			t.Fatalf("asked again: %v (%s)", err, code)
		}
		env.none(t)
	}

	closeIt(env.askFrom("notes", nil, true))
	refused()
	// Another plugin, and the plugin's own page, ask as before.
	closeIt(env.askFrom("other", nil, true))
	closeIt(env.ask("notes", nil))
	now = now.Add(59 * time.Second)
	refused()
	now = now.Add(time.Second)
	closeIt(env.askFrom("notes", nil, true))
	refused()
	env.questions.UserRan("notes")
	c := env.askFrom("notes", nil, true)
	if err := env.answer(env.next(t), "w1", "done", "save"); err != nil {
		t.Fatal(err)
	}
	if got, err := result(t, c); err != nil || got.Button != "save" {
		t.Fatalf("pressed: %+v %v", got, err)
	}
	// A button holds nothing back.
	closeIt(env.askFrom("notes", nil, true))
}
