package command_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// askHome is a writeHome whose saves answer requests to edit a file: File tabs in a layout, and
// threads to tell.
type askHome struct {
	writeHome
	layout  *layouttest.Fake
	threads *commandtest.Thread
	// writing, when set, runs while a write is out.
	writing *func()
}

// duringWrite is the daemon's writer, with a.writing run before each write lands.
type duringWrite struct {
	command.FileWriter
	writing *func()
}

func (d duringWrite) WriteAnywhere(ctx context.Context, w command.FileWrite) (command.FileWriteOutcome, error) {
	if *d.writing != nil {
		(*d.writing)()
	}
	return d.FileWriter.WriteAnywhere(ctx, w)
}

func newAskHome(t *testing.T) askHome {
	t.Helper()
	a := askHome{writeHome: newWriteHome(t), layout: layouttest.New(nil), threads: &commandtest.Thread{}, writing: new(func())}
	grants := preview.NewGrants(preview.NewFloor(a.root, paths.New(a.own)))
	a.reg = newRegistry()
	files := duringWrite{FileWriter: api.NewFilesystem(a.root, projecttest.New(nil), grants), writing: a.writing}
	deps := command.FileWriteDeps{Files: files, Unsaved: a.unsaved, Layout: a.layout, Thread: a.threads}
	if err := command.RegisterFileWrite(a.reg, deps); err != nil {
		t.Fatal(err)
	}
	return a
}

// open opens a File tab of path in the current space, standing for thread's request ask when
// ask is set, and gives its id.
func (a askHome) open(t *testing.T, path, ask, thread string) string {
	t.Helper()
	params := map[string]string{"project": "app", "base": a.checkout, "path": path}
	if ask != "" {
		params["edit"], params["askId"], params["asker"], params["note"] = "1", ask, thread, "put the key on line 2"
	}
	c, err := a.layout.Apply(context.Background(), &core.AddTab{Tab: &core.Tab{Kind: "file", Params: params}}, layout.ApplyOptions{})
	if err != nil {
		t.Fatal(err)
	}
	return c.Result.Tab
}

// space opens a new space and goes there.
func (a askHome) space(t *testing.T) {
	t.Helper()
	if _, err := a.layout.Apply(context.Background(), &core.NewSpace{Switch: true}, layout.ApplyOptions{}); err != nil {
		t.Fatal(err)
	}
}

func (a askHome) params(t *testing.T, tab string) map[string]string {
	t.Helper()
	_, _, tb := a.layout.Snapshot().State.FindTab(tab)
	if tb == nil {
		t.Fatalf("tab %s is gone", tab)
	}
	return tb.Params
}

// sends are the messages sent so far.
func (a askHome) sends() []command.SendThreadMessageParams {
	var out []command.SendThreadMessageParams
	for _, c := range a.threads.Requests() {
		if s, ok := c.(command.SendThreadMessageParams); ok {
			out = append(out, s)
		}
	}
	return out
}

func (a askHome) save(t *testing.T, args map[string]string) command.Result {
	t.Helper()
	res, err := a.reg.Invoke(context.Background(), inWindow, "file.write", args)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

const savedRows = "I saved rows.csv. Continue without reading its values."

// Save and tell thread: the save stands, then the request ends and its thread hears that the
// file was saved, by the path in its checkout and nothing from it. Every other request for the
// file, in another space too, records the save; a request for another file is left alone.
func TestSaveTellsTheThreadThatAsked(t *testing.T) {
	a := newAskHome(t)
	rows := filepath.Join(a.checkout, "rows.csv")
	other := filepath.Join(a.checkout, "other.csv")
	asked := a.open(t, rows, "a-1", "s-1")
	elsewhere := a.open(t, other, "a-3", "s-3")
	a.space(t)
	again := a.open(t, filepath.Join(a.checkout, "rows"), "a-2", "s-2") // the same file, by a link
	a.edit(t, rows, "key=secret\n", a.etag(t, rows))

	res := a.save(t, map[string]string{"path": rows, "tell": "a-1"})
	if a.read(t, rows) != "key=secret\n" {
		t.Fatalf("file holds %q", a.read(t, rows))
	}
	if len(res.Warnings) != 0 || res.LayoutRevision == 0 {
		t.Fatalf("warnings %q, layout revision %d", res.Warnings, res.LayoutRevision)
	}
	sends := a.sends()
	if len(sends) != 1 || sends[0].ThreadID != "s-1" || sends[0].Text != savedRows || sends[0].ByThreadID != "" {
		t.Fatalf("sent %+v, want s-1 told %q as the user", sends, savedRows)
	}
	for _, name := range core.FileAskParams {
		if v, ok := a.params(t, asked)[name]; ok {
			t.Errorf("the answered request kept %s=%q", name, v)
		}
	}
	if got := a.params(t, again)["askSaved"]; got != a.etag(t, rows) {
		t.Errorf("the request in the other space recorded %q, want the save's %q", got, a.etag(t, rows))
	}
	if p := a.params(t, elsewhere); p["askSaved"] != "" || p["askId"] != "a-3" {
		t.Errorf("another file's request became %v", p)
	}
}

// A plain save tells nobody: it records itself on the file's requests, and Save and tell in
// the tab that shows one, in another space or window, tells then without writing, while the
// file is still what that save left.
func TestTellAfterASaveElsewhere(t *testing.T) {
	a := newAskHome(t)
	rows := filepath.Join(a.checkout, "rows.csv")
	asked := a.open(t, rows, "a-1", "s-1")
	a.space(t)
	a.open(t, rows, "", "")
	a.edit(t, rows, "key=secret\n", a.etag(t, rows))
	a.save(t, map[string]string{"path": rows})
	if len(a.sends()) != 0 {
		t.Fatalf("a plain save sent %+v", a.sends())
	}
	if got := a.params(t, asked)["askSaved"]; got != a.etag(t, rows) {
		t.Fatalf("askSaved = %q, want %q", got, a.etag(t, rows))
	}
	res := a.save(t, map[string]string{"path": rows, "tell": "a-1", "saved": "true"})
	if len(res.Warnings) != 0 || len(a.sends()) != 1 || a.sends()[0].Text != savedRows {
		t.Fatalf("warnings %q, sent %+v", res.Warnings, a.sends())
	}
	if _, ok := a.params(t, asked)["askId"]; ok {
		t.Error("the request still stands")
	}
	if a.read(t, rows) != "key=secret\n" {
		t.Errorf("file holds %q", a.read(t, rows))
	}
}

// A plugin's view of the file's own File tab answers the request as the window does. A view of
// another file, and a caller with no view, such as a thread, are refused and tell nobody; nor
// does a write of given text, which is no answer to what the user typed.
func TestAViewOfTheFileTells(t *testing.T) {
	a := newAskHome(t)
	rows := filepath.Join(a.checkout, "rows.csv")
	asked := a.open(t, rows, "a-1", "s-1")
	a.edit(t, rows, "key=secret\n", a.etag(t, rows))
	tell := map[string]string{"path": rows, "tell": "a-1"}
	refused := map[string]struct {
		uctx command.Context
		args map[string]string
		want string
	}{
		"a view of another file": {command.Context{Origin: command.OriginPlugin, ViewFile: filepath.Join(a.checkout, "other.csv")}, tell, "only for the file of its own File tab"},
		"no view":                {command.Context{}, tell, "only the app's window and a plugin's view"},
		"with text":              {inWindow, map[string]string{"path": rows, "tell": "a-1", "text": "x"}, "goes without text"},
		"saved with text":        {inWindow, map[string]string{"path": rows, "tell": "a-1", "saved": "true", "text": "x"}, "goes without text"},
	}
	for name, c := range refused {
		_, err := a.reg.Invoke(context.Background(), c.uctx, "file.write", c.args)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: err = %v, want %q", name, err, c.want)
		}
	}
	if len(a.sends()) != 0 || a.read(t, rows) == "key=secret\n" {
		t.Fatalf("a refused call sent %+v or wrote the file", a.sends())
	}
	view := command.Context{Origin: command.OriginPlugin, ViewFile: rows}
	res, err := a.reg.Invoke(context.Background(), view, "file.write", tell)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Warnings) != 0 || len(a.sends()) != 1 || a.sends()[0].ThreadID != "s-1" || a.read(t, rows) != "key=secret\n" {
		t.Fatalf("warnings %q, sent %+v, file %q", res.Warnings, a.sends(), a.read(t, rows))
	}
	if w, ok := res.JSON.(pageapi.FileWritten); !ok || w.Untold != "" {
		t.Fatalf("JSON %+v", res.JSON)
	}
	if _, ok := a.params(t, asked)["askId"]; ok {
		t.Error("the request still stands")
	}
}

// Without a save of the user's since, or once something else wrote the file, --saved tells
// nobody and writes nothing.
func TestTellOnlyWhatTheUserSaved(t *testing.T) {
	a := newAskHome(t)
	rows := filepath.Join(a.checkout, "rows.csv")
	a.open(t, rows, "a-1", "s-1")
	_, err := a.reg.Invoke(context.Background(), inWindow, "file.write", map[string]string{"path": rows, "tell": "a-1", "saved": "true"})
	wantChanged(t, err, "nothing was told")
	a.edit(t, rows, "key=secret\n", a.etag(t, rows))
	a.save(t, map[string]string{"path": rows})
	if err := os.WriteFile(rows, []byte("a thread wrote\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = a.reg.Invoke(context.Background(), inWindow, "file.write", map[string]string{"path": rows, "tell": "a-1", "saved": "true"})
	wantChanged(t, err, "nothing was told")
	if len(a.sends()) != 0 {
		t.Fatalf("sent %+v", a.sends())
	}
}

// A save that stood stays saved when its thread cannot be told: the request ends all the same,
// and the warning says why, for the band.
func TestSavedButUntold(t *testing.T) {
	tests := []struct {
		name, tell, why string
		fail            error
	}{
		{name: "the send failed", tell: "a-1", fail: errors.New("the thread is gone"), why: "the thread is gone"},
		{name: "the request had ended", tell: "a-9", why: "had ended"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			a := newAskHome(t)
			rows := filepath.Join(a.checkout, "rows.csv")
			asked := a.open(t, rows, "a-1", "s-1")
			if tt.fail != nil {
				a.threads.SendErrs = map[string]error{"s-1": tt.fail}
			}
			a.edit(t, rows, "key=secret\n", a.etag(t, rows))
			res := a.save(t, map[string]string{"path": rows, "tell": tt.tell})
			if a.read(t, rows) != "key=secret\n" {
				t.Fatalf("file holds %q", a.read(t, rows))
			}
			if len(res.Warnings) != 1 || !strings.HasPrefix(res.Warnings[0], command.UntoldWarning) || !strings.Contains(res.Warnings[0], tt.why) {
				t.Fatalf("warnings %q, want why: %q", res.Warnings, tt.why)
			}
			if strings.Contains(res.Warnings[0], "secret") {
				t.Fatalf("the warning holds the text: %q", res.Warnings[0])
			}
			// A page is given the JSON alone, so it says so too.
			if w, ok := res.JSON.(pageapi.FileWritten); !ok || w.Untold == "" || !strings.HasSuffix(res.Warnings[0], w.Untold) {
				t.Fatalf("JSON %+v, warning %q", res.JSON, res.Warnings[0])
			}
			_, standing := a.params(t, asked)["askId"]
			if standing != (tt.tell != "a-1") {
				t.Errorf("request standing: %t", standing)
			}
		})
	}
}

// A request that comes while the write runs is not answered by it: it stands, with no save of
// its own, and the thread told is the one whose request the user answered.
func TestANewerRequestDuringTheSaveStands(t *testing.T) {
	a := newAskHome(t)
	rows := filepath.Join(a.checkout, "rows.csv")
	asked := a.open(t, rows, "a-1", "s-1")
	a.edit(t, rows, "key=secret\n", a.etag(t, rows))
	*a.writing = func() {
		params := a.params(t, asked)
		next := map[string]string{"project": params["project"], "base": params["base"], "path": params["path"], "edit": "1", "askId": "a-2", "asker": "s-2", "note": "line 3 too"}
		if _, err := a.layout.Apply(context.Background(), &core.SetTabParams{Tab: asked, Params: next}, layout.ApplyOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	res := a.save(t, map[string]string{"path": rows, "tell": "a-1"})
	if len(res.Warnings) != 0 {
		t.Fatalf("warnings %q", res.Warnings)
	}
	if p := a.params(t, asked); p["askId"] != "a-2" || p["asker"] != "s-2" || p["askSaved"] != "" {
		t.Errorf("the newer request became %v", p)
	}
	if sends := a.sends(); len(sends) != 1 || sends[0].ThreadID != "s-1" {
		t.Errorf("sent %+v, want s-1 told", sends)
	}
}
