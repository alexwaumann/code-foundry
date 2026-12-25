package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ownFileEnv is the reader plugin with the app's commands and reads of the user's unsaved text.
type ownFileEnv struct {
	*readerEnv
	held    *unsaved.Store
	written *[]string
	// refused is what pages may not read, as the daemon says when asked.
	refused *atomic.Value
}

func newOwnFileEnv(t *testing.T) *ownFileEnv {
	t.Helper()
	deps := pageoptest.Deps()
	all, err := pageop.Providers(deps)
	if err != nil {
		t.Fatal(err)
	}
	mine := []string{"file.edit", "file.discard", "file.unsaved", "file.write"}
	providers := slices.DeleteFunc(all, func(p plugin.Provider) bool { return !slices.Contains(mine, p.Operation().Name) })
	refused := &atomic.Value{}
	refused.Store("")
	r := newReaderEnvWith(t, func(o *plugin.Options) {
		o.Providers = providers
		o.FileRefused = func(path string) bool { return path == refused.Load() }
	})
	var written []string
	if err := command.RegisterFileWrite(r.reg, command.FileWriteDeps{Files: &recordedWrites{written: &written}, Unsaved: deps.Unsaved}); err != nil {
		t.Fatal(err)
	}
	return &ownFileEnv{readerEnv: r, held: deps.Unsaved, written: &written, refused: refused}
}

// recordedWrites writes nothing, and keeps what it was given.
type recordedWrites struct{ written *[]string }

func (w *recordedWrites) WriteAnywhere(_ context.Context, f command.FileWrite) (command.FileWriteOutcome, error) {
	*w.written = append(*w.written, f.Path+": "+string(f.Contents))
	return command.FileWriteOutcome{Path: f.Path, Etag: "written", Size: int64(len(f.Contents))}, nil
}

func (w *recordedWrites) LookAnywhere(_ context.Context, path string) (command.FileWriteOutcome, error) {
	return command.FileWriteOutcome{Path: path, Etag: "now"}, nil
}

// call runs one operation from the page of v, which the window relays.
func (e *ownFileEnv) call(v *plugin.SurfaceView, name string, args any) (json.RawMessage, error) {
	e.t.Helper()
	return e.callBy(v, name, args, true)
}

// callBy runs one operation of the page of v: from the window, or headless, for plugin check
// and plugin act.
func (e *ownFileEnv) callBy(v *plugin.SurfaceView, name string, args any, window bool) (json.RawMessage, error) {
	e.t.Helper()
	raw, err := json.Marshal(args)
	if err != nil {
		e.t.Fatal(err)
	}
	op, _ := pageapi.Lookup(name)
	res, err := e.m.CallFrontend(e.t.Context(), plugin.FrontendCall{Instance: v.Instance, Binding: v.PreferencesID, Version: v.Version,
		Command: name, ArgsJSON: string(raw), ReadOnly: op.Kind == pageapi.Read, Window: window})
	return res.JSON, err
}

// A plugin's view of a File tab is that file's editor: it hands in what the user typed there,
// reads it back, saves it and drops it, as the window does. Only of the file that the daemon
// knows the tab by, where its links lead: another file, a view of no file and a file that pages
// may not read any more are refused, with why, and what is held stays.
func TestAViewHoldsTheTextOfItsFile(t *testing.T) {
	e := newOwnFileEnv(t)
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	notes, other, link := filepath.Join(dir, "notes.md"), filepath.Join(dir, "other.md"), filepath.Join(dir, "link.md")
	for _, f := range []string{notes, other} {
		if err := os.WriteFile(f, []byte("old\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(notes, link); err != nil {
		t.Fatal(err)
	}
	view, model := e.open(link, "s-1")
	if model.Path != link {
		t.Fatalf("the view is of %s", model.Path)
	}
	if !slices.Contains(view.Commands, "file.edit") || !slices.Contains(view.Reads, "file.unsaved") {
		t.Fatalf("a view of a file may not hold its text: %v %v", view.Commands, view.Reads)
	}

	// Its own file, by its link or where that leads.
	got, err := e.call(view, "file.edit", map[string]string{"path": link, "text": "mine\n"})
	if err != nil {
		t.Fatal(err)
	}
	var edited pageapi.FileEdited
	if err := json.Unmarshal(got, &edited); err != nil || edited.Path != notes || edited.Etag == "" {
		t.Fatalf("file.edit gave %s, %v", got, err)
	}
	got, err = e.call(view, "file.unsaved", map[string]string{"path": notes})
	if err != nil {
		t.Fatal(err)
	}
	var back pageapi.UnsavedText
	if err := json.Unmarshal(got, &back); err != nil || back.Text != "mine\n" || back.Etag != edited.Etag || back.Path != notes {
		t.Fatalf("file.unsaved gave %s, %v", got, err)
	}
	// A hand-in over an older text is refused, as from two tabs: the view learns of it as the window does.
	if _, err := e.held.Edit(notes, notes, "the window's\n", edited.Etag); err != nil {
		t.Fatal(err)
	}
	if _, err := e.call(view, "file.edit", map[string]string{"path": notes, "text": "late\n", "etag": edited.Etag}); plugin.ReadErrorCode(err) != pageapi.Changed {
		t.Fatalf("a hand-in over older text: %v", err)
	}

	// plugin check and plugin act call the page's operations for whoever runs them, a thread too:
	// the tab's file is none of theirs.
	for _, c := range []struct {
		name string
		args map[string]string
	}{
		{"file.unsaved", map[string]string{"path": notes}},
		{"file.edit", map[string]string{"path": notes, "text": "headless\n", "etag": edited.Etag}},
		{"file.discard", map[string]string{"path": notes}},
		{"file.write", map[string]string{"path": notes}},
	} {
		got, err := e.callBy(view, c.name, c.args, false)
		if err == nil || strings.Contains(err.Error()+string(got), "the window's") {
			t.Errorf("%s, headless: %s, %v", c.name, got, err)
		}
	}
	if t2, _ := e.held.Get(notes); t2.Text != "the window's\n" || len(*e.written) > 0 {
		t.Fatalf("held %q, wrote %q after the headless calls", t2.Text, *e.written)
	}

	// Another file, its text and its save, are refused with the view's own file named.
	for _, c := range []struct {
		name string
		args map[string]string
	}{
		{"file.edit", map[string]string{"path": other, "text": "theirs"}},
		{"file.discard", map[string]string{"path": other}},
		{"file.write", map[string]string{"path": other}},
		{"file.unsaved", map[string]string{"path": other}},
	} {
		if _, err := e.call(view, c.name, c.args); plugin.ReadErrorCode(err) != pageapi.Invalid || !strings.Contains(err.Error(), "own File tab") {
			t.Errorf("%s of another file: %v", c.name, err)
		}
	}

	// The save writes what is held, over the file it was typed over.
	if _, err := e.call(view, "file.write", map[string]string{"path": link}); err != nil {
		t.Fatal(err)
	}
	if want := []string{link + ": the window's\n"}; !slices.Equal(*e.written, want) || e.held.Has(notes) {
		t.Fatalf("wrote %q, held %v", *e.written, e.held.Has(notes))
	}
	if _, err := e.call(view, "file.edit", map[string]string{"path": notes, "text": "again\n"}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.call(view, "file.discard", map[string]string{"path": notes}); err != nil || e.held.Has(notes) {
		t.Fatalf("file.discard: %v, held %v", err, e.held.Has(notes))
	}
	if _, err := e.call(view, "file.unsaved", map[string]string{"path": notes}); plugin.ReadErrorCode(err) != pageapi.NotFound {
		t.Fatalf("file.unsaved with none: %v", err)
	}

	// Pages may not read where the link leads now: the view holds nothing of it.
	if _, err := e.held.Edit(notes, notes, "secret\n", ""); err != nil {
		t.Fatal(err)
	}
	e.refused.Store(notes)
	for _, c := range []struct {
		name string
		args map[string]string
	}{
		{"file.edit", map[string]string{"path": notes, "text": "x"}},
		{"file.discard", map[string]string{"path": notes}},
		{"file.write", map[string]string{"path": notes}},
		{"file.unsaved", map[string]string{"path": notes}},
	} {
		got, err := e.call(view, c.name, c.args)
		if err == nil || strings.Contains(err.Error()+string(got), "secret") {
			t.Errorf("%s of a file pages may not read: %s, %v", c.name, got, err)
		}
	}
	if t2, _ := e.held.Get(notes); t2.Text != "secret\n" {
		t.Fatalf("held %q after the refusals", t2.Text)
	}
	e.refused.Store("")

	// A view of no file is offered none of it, and the command refuses it all the same.
	board, _ := e.next(e.watchTarget("board", "", "s-1"))
	if slices.Contains(board.Commands, "file.edit") || slices.Contains(board.Reads, "file.unsaved") {
		t.Fatalf("a view of no file is offered %v %v", board.Commands, board.Reads)
	}
	if _, err := e.call(board, "file.edit", map[string]string{"path": notes, "text": "x"}); err == nil || !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatalf("file.edit from a view of no file: %v", err)
	}
	if _, err := e.call(board, "file.write", map[string]string{"path": notes}); err == nil || !strings.Contains(err.Error(), "only the app's window and a plugin's view of the file's own File tab") {
		t.Fatalf("a save from a view of no file: %v", err)
	}
}
