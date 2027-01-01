package plugin_test

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"strings"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// viewsSeen hears each ShowView of the window.
type viewsSeen chan map[string]string

func (v viewsSeen) Emit(i *v1.UiIntent) int {
	if s := i.GetShowView(); s != nil {
		p := maps.Clone(s.GetParams())
		p["view"] = s.GetName()
		v <- p
	}
	return 1
}

func (viewsSeen) Windows() int { return 1 }

func (v viewsSeen) next(t *testing.T) map[string]string {
	t.Helper()
	select {
	case p := <-v:
		return p
	case <-time.After(10 * time.Second):
		t.Fatal("no ShowView")
		return nil
	}
}

// A plugin's backend asks a question (dialog.show) and hears the button that the user pressed.
// One the user closed holds its next back, until the user runs one of the plugin's commands. It
// is the plugin's: when the plugin stops, its question closes with a word of why.
func TestABackendsQuestion(t *testing.T) {
	questions := command.NewQuestions(oneWindow{})
	e := newEnv(t, func(o *plugin.Options) { o.UserRan = questions.UserRan })
	e.install(e.opts.Dir, "hello", "ok", testManifest("hello"))
	m := e.start()
	if _, err := m.Enable(t.Context(), "hello", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("hello", plugin.StateRunning)
	seen := make(viewsSeen, 8)
	e.reg.SetDialogs(command.AppDialogs{Emitter: seen, Questions: questions})
	if err := errors.Join(command.RegisterDialogAnswers(e.reg), command.RegisterDialogShow(e.reg)); err != nil {
		t.Fatal(err)
	}
	// The plugin's command, run by the user (the window's) or by the plugin itself.
	byUser, byPlugin := command.Context{Window: true, ActiveView: "projects"}, command.Context{Origin: command.OriginPlugin}
	askAs := func(uctx command.Context) chan command.Result {
		out := make(chan command.Result, 1)
		go func() {
			r, err := e.invoke("plugin.hello.ask", nil, uctx)
			if err != nil {
				r.Message = err.Error()
			}
			out <- r
		}()
		return out
	}
	ask := func() chan command.Result { return askAs(byUser) }
	answer := func(q map[string]string, answer, value string) {
		t.Helper()
		if _, err := e.reg.Invoke(context.Background(), command.Context{Window: true, ActiveView: "projects"}, "dialog.answered",
			map[string]string{"dialog": q["id"], "window": "w1", "answer": answer, "value": value}); err != nil {
			t.Fatal(err)
		}
	}

	asked := ask()
	q := seen.next(t)
	if q["view"] != command.ViewDialogShow || q["title"] != "Publish the notes?" || q["window"] != "w1" {
		t.Fatalf("shown %v", q)
	}
	if _, err := e.reg.Invoke(context.Background(), command.Context{Window: true, ActiveView: "projects"}, "dialog.answered",
		map[string]string{"dialog": q["id"], "window": "w1", "answer": "done", "value": "publish"}); err != nil {
		t.Fatal(err)
	}
	r := <-asked
	if js, _ := r.EncodeJSON(); r.Message != "the user pressed publish" || js != `{"status":"resolved","data":{"button":"publish"}}` {
		t.Fatalf("answered %q %s", r.Message, js)
	}

	asked = askAs(byPlugin)
	answer(seen.next(t), "declined", "outside")
	if r := <-asked; r.Message != "the user closed the question (outside)" {
		t.Fatalf("closed: %q", r.Message)
	}
	if r := <-askAs(byPlugin); !strings.HasPrefix(r.Message, fmt.Sprintf(`code %d {"code":"unavailable"}: `, pluginsdk.CodeUnavailable)) || !strings.Contains(r.Message, "closed Test hello's last question a moment ago") {
		t.Fatalf("asked again: %q", r.Message)
	}
	asked = ask()
	answer(seen.next(t), "done", "publish")
	<-asked

	asked = ask()
	q = seen.next(t)
	if _, err := m.Disable(t.Context(), "hello"); err != nil {
		t.Fatal(err)
	}
	if closed := seen.next(t); closed["view"] != command.ViewDialogClose || closed["id"] != q["id"] || closed["said"] != "Test hello stopped, so its question closed." {
		t.Fatalf("closed with %v", closed)
	}
	<-asked
}

// A plugin's backend has the user pick (picker.show) only while one of its commands runs for the
// user: run by the plugin itself, it is refused at once. The pick closes when that command ends.
func TestABackendsPick(t *testing.T) {
	e := newEnv(t, nil)
	e.install(e.opts.Dir, "hello", "ok", testManifest("hello"))
	m := e.start()
	if _, err := m.Enable(t.Context(), "hello", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("hello", plugin.StateRunning)
	seen := make(viewsSeen, 8)
	e.reg.SetDialogs(command.AppDialogs{Emitter: seen, Waits: windowdialog.New[command.DialogAnswer](oneWindow{}, command.DialogWords)})
	if err := errors.Join(command.RegisterDialogAnswers(e.reg), command.RegisterPickerShow(e.reg)); err != nil {
		t.Fatal(err)
	}
	byUser, byPlugin := command.Context{Window: true, ActiveView: "projects"}, command.Context{Origin: command.OriginPlugin}
	run := func(name string, args map[string]string, uctx command.Context) chan string {
		out := make(chan string, 1)
		go func() {
			r, err := e.invoke(name, args, uctx)
			if err != nil {
				r.Message = err.Error()
			}
			out <- r.Message
		}()
		return out
	}

	picked := run("plugin.hello.pick", nil, byUser)
	p := seen.next(t)
	if p["view"] != command.ViewPickerShow || p["title"] != "Branch" || p["caller"] != "Test hello" {
		t.Fatalf("shown %v", p)
	}
	if _, err := e.reg.Invoke(context.Background(), byUser, "dialog.answered",
		map[string]string{"dialog": p["id"], "window": "w1", "answer": "done", "value": "main"}); err != nil {
		t.Fatal(err)
	}
	if got := <-picked; got != "the user picked main" {
		t.Fatalf("picked: %q", got)
	}

	if got := <-run("plugin.hello.pick", nil, byPlugin); !strings.Contains(got, "only while one of its commands runs for the user") {
		t.Fatalf("by the plugin: %q", got)
	}

	left := run("plugin.hello.pick", map[string]string{"leave": "1"}, byUser)
	p = seen.next(t)
	<-run("plugin.hello.release", nil, byPlugin)
	if got := <-left; got != "left" {
		t.Fatalf("left: %q", got)
	}
	if closed := seen.next(t); closed["view"] != command.ViewDialogClose || closed["id"] != p["id"] || closed["said"] != "" {
		t.Fatalf("closed with %v", closed)
	}
	if got := <-run("plugin.hello.later", nil, byPlugin); !strings.Contains(got, "context canceled") {
		t.Fatalf("the pick left behind: %q", got)
	}
}
