package command_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// wantChanged fails unless err is a refusal with the code changed that says each of says.
func wantChanged(t *testing.T, err error, says ...string) {
	t.Helper()
	var coded *pageapi.Error
	if !errors.As(err, &coded) || coded.Code != pageapi.Changed {
		t.Fatalf("err = %v, want the code changed", err)
	}
	for _, s := range says {
		if !strings.Contains(err.Error(), s) {
			t.Errorf("err = %v, want it to say %q", err, s)
		}
	}
}

// edit hands text in as the window does, and gives the etag it got.
func (h writeHome) edit(t *testing.T, path, text, etag string) string {
	t.Helper()
	res, err := h.reg.Invoke(context.Background(), inWindow, "file.edit", map[string]string{"path": path, "text": text, "etag": etag})
	if err != nil {
		t.Fatal(err)
	}
	return res.JSON.(pageapi.FileEdited).Etag
}

// The unsaved text is the user's: only their window hands it in, reads it back, saves it and drops
// it, and a plugin's view of the file's own File tab (internal/store/plugin
// TestAViewHoldsTheTextOfItsFile). Everybody else is refused with why, and nothing of it changes or
// comes out.
func TestOthersCannotTouchUnsavedText(t *testing.T) {
	h := newWriteHome(t)
	rows := filepath.Join(h.checkout, "rows.csv")
	etag := h.edit(t, rows, "secret\n", h.etag(t, rows))
	callers := map[string]command.Context{
		"the CLI":                    writeCLI,
		"a thread's model":           writeThread,
		"Ember":                      command.Context{}.ByAgent("s-ember"),
		"a page":                     writePage,
		"a page through the window":  {ActiveThreadID: "s-1", Window: true, Origin: command.OriginPage, ActiveView: "thread"},
		"a plugin":                   {Window: true, Origin: command.OriginPlugin, ActiveView: "thread"},
		"a view of another file":     {Origin: command.OriginPlugin, ViewFile: filepath.Join(h.checkout, "other.csv")},
		"a view that says it is one": {Origin: command.OriginPage, ViewFile: rows},
	}
	for who, ctx := range callers {
		t.Run(who, func(t *testing.T) {
			for _, call := range []struct {
				name string
				args map[string]string
			}{
				{"file.edit", map[string]string{"path": rows, "text": "theirs", "etag": etag}},
				{"file.discard", map[string]string{"path": rows}},
				{"file.write", map[string]string{"path": rows}},
				{"file.write", map[string]string{"path": rows, "etag": h.etag(t, rows)}},
				{"file.unsaved", map[string]string{"path": rows}},
			} {
				res, err := h.reg.Invoke(context.Background(), ctx, call.name, call.args)
				if err == nil {
					t.Fatalf("%s %v answered %+v", call.name, call.args, res)
				}
				if strings.Contains(err.Error(), "secret") || strings.Contains(res.Message, "secret") {
					t.Fatalf("%s told %v", call.name, err)
				}
				if call.name != "file.unsaved" && !strings.Contains(err.Error(), "only the app's window") && !strings.Contains(err.Error(), "only for the file of its own File tab") {
					t.Errorf("%s: %v, want why", call.name, err)
				}
			}
		})
	}
	if got, _ := h.unsaved.Get(rows); got.Text != "secret\n" || got.Etag != etag {
		t.Fatalf("held %+v after the refusals", got)
	}
	if got := h.read(t, rows); got != "old\n" {
		t.Fatalf("rows.csv = %q, want nothing written", got)
	}
	// Who forgot the text hears what to pass.
	_, err := h.reg.Invoke(context.Background(), writeThread, "file.write", map[string]string{"path": rows})
	var ae *command.ArgError
	if !errors.As(err, &ae) || !strings.Contains(err.Error(), "--text") {
		t.Fatalf("file.write without text from a thread = %v", err)
	}
	// Reading it back gives the text to the window alone.
	res, err := h.reg.Invoke(context.Background(), inWindow, "file.unsaved", map[string]string{"path": rows})
	if err != nil {
		t.Fatal(err)
	}
	files := res.JSON.(command.UnsavedFiles).Files
	if len(files) != 1 || files[0].Text == nil || *files[0].Text != "secret\n" || files[0].Etag != etag {
		t.Fatalf("read back %+v", files)
	}
	res, _ = h.reg.Invoke(context.Background(), inWindow, "file.unsaved", nil)
	if list := res.JSON.(command.UnsavedFiles).Files; len(list) != 1 || list[0].Text != nil || list[0].Path != rows {
		t.Fatalf("the list %+v, want the file without its text", list)
	}
}

// A save writes what is held, over the file it was typed over, and the text goes. A file that
// changed or went since is not replaced: the text stays, and the window passes the etag the file
// has now (Overwrite) or create.
func TestSaveWritesWhatIsHeld(t *testing.T) {
	ctx := context.Background()
	h := newWriteHome(t)
	rows := filepath.Join(h.checkout, "rows.csv")
	h.edit(t, rows, "first\n", h.etag(t, rows))
	res, err := h.reg.Invoke(ctx, inWindow, "file.write", map[string]string{"path": rows})
	if err != nil {
		t.Fatal(err)
	}
	if got := res.JSON.(pageapi.FileWritten); got.Unsaved || got.Created || got.Etag != h.etag(t, rows) || h.read(t, rows) != "first\n" {
		t.Fatalf("save = %+v, file %q", got, h.read(t, rows))
	}
	if h.unsaved.Has(rows) {
		t.Fatal("the saved text is still held")
	}

	// Changed on disk since: refused, and kept.
	before := h.etag(t, rows)
	h.edit(t, rows, "second\n", before)
	if err := os.WriteFile(rows, []byte("by a thread\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	now := h.etag(t, rows)
	_, err = h.reg.Invoke(ctx, inWindow, "file.write", map[string]string{"path": rows})
	wantChanged(t, err, "changed since the unsaved text was typed over it", "pass etag "+now)
	if got, _ := h.unsaved.Get(rows); got.Text != "second\n" || h.read(t, rows) != "by a thread\n" {
		t.Fatalf("held %q, file %q", got.Text, h.read(t, rows))
	}
	// Overwrite: the etag it has now.
	if _, err := h.reg.Invoke(ctx, inWindow, "file.write", map[string]string{"path": rows, "etag": now}); err != nil {
		t.Fatal(err)
	}
	if h.read(t, rows) != "second\n" || h.unsaved.Has(rows) {
		t.Fatalf("overwrite left %q", h.read(t, rows))
	}

	// Gone since: refused, kept, and made again with create.
	h.edit(t, rows, "third\n", h.etag(t, rows))
	if err := os.Remove(rows); err != nil {
		t.Fatal(err)
	}
	_, err = h.reg.Invoke(ctx, inWindow, "file.write", map[string]string{"path": rows})
	wantChanged(t, err, "nothing is at", "pass create")
	if !h.unsaved.Has(rows) {
		t.Fatal("the text went with the file")
	}
	res, err = h.reg.Invoke(ctx, inWindow, "file.write", map[string]string{"path": rows, "create": "true"})
	if err != nil || !res.JSON.(pageapi.FileWritten).Created || h.read(t, rows) != "third\n" {
		t.Fatalf("create = %+v, %v", res.JSON, err)
	}

	// Nothing held: the window hands it in again first.
	_, err = h.reg.Invoke(ctx, inWindow, "file.write", map[string]string{"path": rows})
	wantChanged(t, err, "has no unsaved text")
}

// A new file the user is typing: the text was typed over nothing, so a save makes the file, and
// one that appeared meanwhile is not replaced.
func TestSaveOfANewFile(t *testing.T) {
	ctx := context.Background()
	h := newWriteHome(t)
	p := filepath.Join(h.checkout, "notes.md")
	h.edit(t, p, "# notes\n", "")
	if !h.unsaved.Has(p) {
		t.Fatal("a file that is not there has no text")
	}
	if err := os.WriteFile(p, []byte("theirs\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := h.reg.Invoke(ctx, inWindow, "file.write", map[string]string{"path": p})
	wantChanged(t, err, "is there now", "pass etag "+h.etag(t, p))
	if err := os.Remove(p); err != nil {
		t.Fatal(err)
	}
	res, err := h.reg.Invoke(ctx, inWindow, "file.write", map[string]string{"path": p})
	if err != nil || !res.JSON.(pageapi.FileWritten).Created || h.read(t, p) != "# notes\n" {
		t.Fatalf("save = %+v, %v", res.JSON, err)
	}
}

// Two tabs of one file: the one that is behind is refused and keeps its text, until its user takes
// the newer text or hands theirs in over it. Neither is ever lost without their word.
func TestTwoTabsOfOneFile(t *testing.T) {
	ctx := context.Background()
	h := newWriteHome(t)
	rows := filepath.Join(h.checkout, "rows.csv")
	disk := h.etag(t, rows)
	a := h.edit(t, rows, "from a\n", disk)
	// b began on the same file, and hands in later.
	_, err := h.reg.Invoke(ctx, inWindow, "file.edit", map[string]string{"path": rows, "text": "from b\n", "etag": disk})
	wantChanged(t, err, "newer unsaved text", "not taken")
	// b drops nothing of a's either.
	_, err = h.reg.Invoke(ctx, inWindow, "file.discard", map[string]string{"path": rows, "etag": disk})
	wantChanged(t, err, "nothing was dropped")
	// Keep mine: b hands in over a's text, by its etag; a is behind now.
	b := h.edit(t, rows, "from b\n", a)
	_, err = h.reg.Invoke(ctx, inWindow, "file.edit", map[string]string{"path": rows, "text": "from a, more\n", "etag": a})
	wantChanged(t, err, "newer unsaved text")
	if got, _ := h.unsaved.Get(rows); got.Text != "from b\n" || got.Etag != b {
		t.Fatalf("held %+v", got)
	}
	// Through a link, it is the same file.
	_, err = h.reg.Invoke(ctx, inWindow, "file.edit", map[string]string{"path": filepath.Join(h.checkout, "rows"), "text": "x", "etag": disk})
	wantChanged(t, err)
	res, err := h.reg.Invoke(ctx, inWindow, "file.discard", map[string]string{"path": filepath.Join(h.checkout, "rows"), "etag": b})
	if err != nil || !res.JSON.(pageapi.FileDiscarded).Discarded || h.unsaved.Has(rows) {
		t.Fatalf("discard = %+v, %v", res.JSON, err)
	}
}

// A text that is the file's, as it was in the version it was typed over, is no unsaved text: a
// view that hands in by itself marks no file as unsaved, and one typed back to the file lets go of
// what it held. Only that version counts: the text over a file that changed meanwhile stays, also
// when it is what the file is now, since the user's text is never lost.
func TestTextOfTheFileHoldsNothing(t *testing.T) {
	ctx := context.Background()
	h := newWriteHome(t)
	rows := filepath.Join(h.checkout, "rows.csv")
	view := command.Context{Origin: command.OriginPlugin, ViewFile: rows}
	edit := func(text, etag string) (pageapi.FileEdited, error) {
		t.Helper()
		res, err := h.reg.Invoke(ctx, view, "file.edit", map[string]string{"path": rows, "text": text, "etag": etag})
		if err != nil {
			return pageapi.FileEdited{}, err
		}
		return res.JSON.(pageapi.FileEdited), nil
	}
	disk, was := h.etag(t, rows), h.read(t, rows)
	got, err := edit(was, disk)
	if err != nil || got.Etag != disk || h.unsaved.Has(rows) {
		t.Fatalf("hand-in of the file's text = %+v, %v; held %v: want nothing held and the file's etag", got, err, h.unsaved.Has(rows))
	}
	typed, err := edit("typed\n", got.Etag)
	if err != nil || !h.unsaved.Has(rows) {
		t.Fatalf("hand-in of typed text = %+v, %v", typed, err)
	}
	// Typed back: what it held goes.
	if got, err = edit(was, typed.Etag); err != nil || got.Etag != disk || h.unsaved.Has(rows) {
		t.Fatalf("hand-in typed back = %+v, %v; held %v", got, err, h.unsaved.Has(rows))
	}
	// Another tab's text stays: this one is behind, as with any other text.
	other := h.edit(t, rows, "other tab\n", disk)
	_, err = edit(was, disk)
	wantChanged(t, err, "newer unsaved text")
	if held, _ := h.unsaved.Get(rows); held.Text != "other tab\n" {
		t.Fatalf("held %q, want the other tab's", held.Text)
	}
	// The file changes on disk under the text: the version it was typed over is no longer there,
	// so the text stays, whether it is that version's or the file's now.
	if err := os.WriteFile(rows, []byte("meanwhile\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{was, "meanwhile\n"} {
		got, err := edit(text, other)
		if err != nil {
			t.Fatal(err)
		}
		if held, _ := h.unsaved.Get(rows); held.Text != text || held.Base != disk {
			t.Fatalf("hand-in of %q over a changed file: held %+v, want it over %s", text, held, disk)
		}
		other = got.Etag
	}
	_, err = h.reg.Invoke(ctx, view, "file.write", map[string]string{"path": rows})
	wantChanged(t, err, "changed since")
}

// A thread writes a file that has unsaved text: it is written, the thread is told, and the text
// stays, typed over the file as it was. The window shows "Changed on disk".
func TestAThreadWritesOverUnsavedText(t *testing.T) {
	ctx := context.Background()
	h := newWriteHome(t)
	rows := filepath.Join(h.checkout, "rows.csv")
	disk := h.etag(t, rows)
	etag := h.edit(t, rows, "typing\n", disk)
	res, err := h.reg.Invoke(ctx, writeThread, "file.write", map[string]string{"path": rows, "text": "the thread's\n", "etag": disk})
	if err != nil {
		t.Fatal(err)
	}
	if !res.JSON.(pageapi.FileWritten).Unsaved || !strings.Contains(res.Message, "unsaved text") {
		t.Fatalf("result %+v %q, want it to say the user has unsaved text", res.JSON, res.Message)
	}
	if strings.Contains(res.Message, "typing") {
		t.Fatalf("the thread was told the text: %q", res.Message)
	}
	if got, _ := h.unsaved.Get(rows); got.Text != "typing\n" || got.Etag != etag || got.Base != disk {
		t.Fatalf("held %+v", got)
	}
}

// restarted is h after a restart of the daemon: the same files, and nothing held.
func (h writeHome) restarted(t *testing.T) writeHome {
	t.Helper()
	grants := preview.NewGrants(preview.NewFloor(h.root, paths.New(h.own)))
	h.reg, h.unsaved = newRegistry(), unsaved.New(nil)
	if err := command.RegisterFileWrite(h.reg, command.FileWriteDeps{Files: api.NewFilesystem(h.root, projecttest.New(nil), grants), Unsaved: h.unsaved}); err != nil {
		t.Fatal(err)
	}
	return h
}

// The daemon restarted under a living window: its next hand-in names an etag the new daemon never
// gave, and is taken over the file it began on, so a save still checks that file.
func TestHandInAgainAfterARestart(t *testing.T) {
	h := newWriteHome(t)
	rows := filepath.Join(h.checkout, "rows.csv")
	disk := h.etag(t, rows)
	old := h.edit(t, rows, "typed\n", disk)
	h = h.restarted(t)
	if h.unsaved.Has(rows) {
		t.Fatal("a new daemon holds the text")
	}
	again := h.edit(t, rows, "typed\n", old)
	if again == old {
		t.Fatal("the same etag again")
	}
	if got, _ := h.unsaved.Get(rows); got.Base != disk {
		t.Fatalf("base %q, want the file's %q", got.Base, disk)
	}
	if _, err := h.reg.Invoke(context.Background(), inWindow, "file.write", map[string]string{"path": rows}); err != nil || h.read(t, rows) != "typed\n" {
		t.Fatalf("save after the restart: %v, %q", err, h.read(t, rows))
	}
	// Changed on disk while the daemon was down: the save is refused, the text kept.
	h = h.restarted(t)
	if err := os.WriteFile(rows, []byte("meanwhile\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	h.edit(t, rows, "typed more\n", again)
	_, err := h.reg.Invoke(context.Background(), inWindow, "file.write", map[string]string{"path": rows})
	wantChanged(t, err, "changed since")
}

// A plugin's view keeps its text in its page while the daemon restarts. Its save after the restart
// finds nothing held, which is `changed` and writes nothing. The plugin skill's example (files.md,
// Editing in a File tab) hands in again when the file has no unsaved text any more, and before each
// save, with the etag of its last hand-in, and so saves what the user sees.
func TestAViewSavesAfterARestart(t *testing.T) {
	h := newWriteHome(t)
	rows := filepath.Join(h.checkout, "rows.csv")
	view := command.Context{Origin: command.OriginPlugin, ViewFile: rows}
	ctx := context.Background()
	res, err := h.reg.Invoke(ctx, view, "file.edit", map[string]string{"path": rows, "text": "typed\n", "etag": h.etag(t, rows)})
	if err != nil {
		t.Fatal(err)
	}
	last := res.JSON.(pageapi.FileEdited).Etag
	was := h.read(t, rows)
	h = h.restarted(t)
	_, err = h.reg.Invoke(ctx, view, "file.write", map[string]string{"path": rows})
	wantChanged(t, err, "has no unsaved text", "restarted")
	if h.read(t, rows) != was {
		t.Fatal("a save of nothing held wrote")
	}
	if _, err := h.reg.Invoke(ctx, view, "file.edit", map[string]string{"path": rows, "text": "typed\n", "etag": last}); err != nil {
		t.Fatalf("hand-in after the restart: %v", err)
	}
	if _, err := h.reg.Invoke(ctx, view, "file.write", map[string]string{"path": rows}); err != nil || h.read(t, rows) != "typed\n" {
		t.Fatalf("save after the hand-in: %v, %q", err, h.read(t, rows))
	}
}

// What ends the daemon names the unsaved text it loses, also asked from no window.
func TestEndingTheDaemonNamesUnsavedText(t *testing.T) {
	ctx := context.Background()
	held := unsaved.New(nil)
	home, _ := os.UserHomeDir()
	for _, p := range []string{"a.go", "b.go", "c.go", "d.go"} {
		if _, err := held.Edit(filepath.Join(home, "src", p), "", "x", ""); err != nil {
			t.Fatal(err)
		}
	}
	u := &commandtest.Update{Current: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_IDLE}}
	reg := newAppRegistry(t, u, &commandtest.Thread{}, command.AppDeps{Unsaved: held, Stop: func() error { return nil }, Restart: func() {}})
	for name, want := range map[string]string{
		"app.restart": "The unsaved text of 4 files (~/src/a.go, ~/src/b.go, ~/src/c.go and 1 more) is lost. Restart Code Foundry?",
		"daemon.stop": "The unsaved text of 4 files (~/src/a.go, ~/src/b.go, ~/src/c.go and 1 more) is lost, unless a window that shows it stays open until the daemon starts again. Stop the daemon?",
	} {
		_, err := reg.Invoke(ctx, command.Context{}, name, nil)
		var ce *command.ConfirmError
		if !errors.As(err, &ce) || !strings.HasPrefix(ce.Message, want) {
			t.Errorf("%s asks %v, want %q", name, err, want)
		}
	}
	// The window alone keeps the daemon and its text: it asks nothing.
	if _, err := reg.Invoke(ctx, command.Context{}, "app.restart", map[string]string{"window": "true"}); err != nil {
		var ce *command.ConfirmError
		if errors.As(err, &ce) {
			t.Fatalf("app.restart --window asks %q", ce.Message)
		}
	}
	one := unsaved.New(nil)
	one.Edit(filepath.Join(home, "x.txt"), "", "x", "")
	if got := command.UnsavedNote(one.List(), ""); got != "The unsaved text of ~/x.txt is lost. " {
		t.Errorf("one file: %q", got)
	}
	if got := command.UnsavedNote(nil, "unless"); got != "" {
		t.Errorf("none: %q", got)
	}
}

// Past the limits a text is refused with a sentence, and nothing held goes to make room.
func TestUnsavedTextLimits(t *testing.T) {
	h := newWriteHome(t)
	rows := filepath.Join(h.checkout, "rows.csv")
	_, err := h.reg.Invoke(context.Background(), inWindow, "file.edit", map[string]string{"path": rows, "text": strings.Repeat("x", unsaved.MaxText+1)})
	var ae *command.ArgError
	if !errors.As(err, &ae) || !strings.Contains(err.Error(), "more than the 1.0 MiB the editor takes") {
		t.Fatalf("too large: %v", err)
	}
	full := strings.Repeat("x", unsaved.MaxText)
	for i := range unsaved.MaxTotal / unsaved.MaxText {
		h.unsaved.Edit(filepath.Join(h.checkout, "f", string(rune('a'+i%26))+string(rune('a'+i/26))), "", full, "")
	}
	_, err = h.reg.Invoke(context.Background(), inWindow, "file.edit", map[string]string{"path": rows, "text": "one more"})
	if connect.CodeOf(err) != connect.CodeResourceExhausted || !strings.Contains(err.Error(), "save or discard another file's") {
		t.Fatalf("full: %v", err)
	}
	if len(h.unsaved.List()) != unsaved.MaxTotal/unsaved.MaxText {
		t.Fatal("a held text went")
	}
}
