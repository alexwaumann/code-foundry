package command_test

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// windowAt is the app's window, which runs file.picked.
var windowAt = command.Context{Window: true, ActiveView: "thread"}

// dialogWindows are the windows of a save-as test: their ids, the one in front first, and what
// the window in front answers when it is asked to show the dialog.
type dialogWindows struct {
	mu     sync.Mutex
	front  []string
	asked  []map[string]string
	answer func(params map[string]string)
}

func (w *dialogWindows) Front() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]string(nil), w.front...)
}

// Emit is the window that a ShowView of file.save-as reaches: every window hears of it.
func (w *dialogWindows) Emit(intent *v1.UiIntent) int {
	sv := intent.GetShowView()
	if sv.GetName() != command.ViewSaveAs {
		return 0
	}
	w.mu.Lock()
	w.asked = append(w.asked, sv.GetParams())
	answer := w.answer
	w.mu.Unlock()
	if answer != nil {
		go answer(sv.GetParams())
	}
	return len(w.Front())
}

func (w *dialogWindows) Windows() int { return len(w.Front()) }

// saveAsHome is writeHome with save dialogs in its windows.
func saveAsHome(t *testing.T, wait time.Duration) (writeHome, *dialogWindows) {
	t.Helper()
	h := newWriteHome(t)
	w := &dialogWindows{front: []string{"front", "back"}}
	grants := preview.NewGrants(preview.NewFloor(h.root, paths.New(h.own)))
	h.reg, h.unsaved = newRegistry(), unsaved.New(nil)
	if err := command.RegisterFileWrite(h.reg, command.FileWriteDeps{
		Files: api.NewFilesystem(h.root, projecttest.New(nil), grants), Unsaved: h.unsaved,
		Dialogs: windowdialog.New[string](w, wait, command.SaveDialogWords), Emitter: w,
	}); err != nil {
		t.Fatal(err)
	}
	return h, w
}

// pick answers as the window that the user picked p in: window is who answers.
func pick(t *testing.T, h writeHome, window, p string) func(map[string]string) {
	return func(params map[string]string) {
		args := map[string]string{"dialog": params["id"], "window": window, "answer": "picked", "path": p}
		if p == "" {
			args = map[string]string{"dialog": params["id"], "window": window, "answer": "cancelled"}
		}
		if _, err := h.reg.Invoke(context.Background(), windowAt, "file.picked", args); err != nil && window == params["window"] {
			t.Errorf("file.picked: %v", err)
		}
	}
}

func TestSaveAsWritesWhereTheUserPicked(t *testing.T) {
	ctx := context.Background()
	h, w := saveAsHome(t, time.Minute)
	picked := filepath.Join(h.outside, "report.md")
	w.answer = pick(t, h, "front", picked)

	res, err := h.reg.Invoke(ctx, writePage, "file.write", map[string]string{"path": filepath.Join(h.checkout, "notes", "report.md"), "text": "# Report\n", "save-as": "true"})
	if err != nil {
		t.Fatal(err)
	}
	written := res.JSON.(pageapi.FileWritten)
	if written.Path != picked || !written.Created || written.Etag != h.etag(t, picked) || written.Cancelled {
		t.Errorf("result %+v", written)
	}
	if got := h.read(t, picked); got != "# Report\n" {
		t.Errorf("the picked place has %q", got)
	}
	// Only the window in front is named, with the folder to open in and the name; never the text.
	asked := w.asked[0]
	if asked["window"] != "front" || asked["folder"] != filepath.Join(h.checkout, "notes") || asked["name"] != "report.md" || asked["id"] == "" || len(asked) != 4 {
		t.Errorf("the window was asked %v", asked)
	}

	// The dialog asked before it replaced: what is there is replaced, bytes too.
	rows := filepath.Join(h.checkout, "rows.csv")
	w.answer = pick(t, h, "front", rows)
	res, err = h.reg.Invoke(ctx, writeCLI, "file.write", map[string]string{"path": rows, "contents": base64.StdEncoding.EncodeToString([]byte{0, 1, 2}), "save-as": "true"})
	if err != nil {
		t.Fatal(err)
	}
	if written := res.JSON.(pageapi.FileWritten); written.Created || written.Size != 3 || h.read(t, rows) != "\x00\x01\x02" {
		t.Errorf("replaced: %+v, file %q", written, h.read(t, rows))
	}
}

func TestSaveAsCancelledIsAnAnswer(t *testing.T) {
	h, w := saveAsHome(t, time.Minute)
	w.answer = pick(t, h, "front", "")
	res, err := h.reg.Invoke(context.Background(), writePage, "file.write", map[string]string{"path": filepath.Join(h.outside, "a.txt"), "text": "a", "save-as": "true"})
	if err != nil {
		t.Fatal(err)
	}
	if written := res.JSON.(pageapi.FileWritten); !written.Cancelled || written.Path != "" || !strings.Contains(res.Message, "cancelled") {
		t.Errorf("result %+v, %q", written, res.Message)
	}
	if _, err := os.Stat(filepath.Join(h.outside, "a.txt")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a cancelled dialog wrote: %v", err)
	}
}

func TestSaveAsRefusals(t *testing.T) {
	ctx := context.Background()
	coded := func(t *testing.T, err error, code pageapi.ErrorCode, says string) {
		t.Helper()
		var pe *pageapi.Error
		if !errors.As(err, &pe) || pe.Code != code || !strings.Contains(err.Error(), says) {
			t.Fatalf("err = %v, want %s that says %q", err, code, says)
		}
	}
	h, w := saveAsHome(t, time.Minute)
	target := filepath.Join(h.outside, "x.txt")
	write := func(uctx command.Context, more ...string) error {
		args := map[string]string{"path": target, "text": "x", "save-as": "true"}
		for i := 0; i+1 < len(more); i += 2 {
			args[more[i]] = more[i+1]
		}
		_, err := h.reg.Invoke(ctx, uctx, "file.write", args)
		return err
	}

	if err := write(writeThread); connect.CodeOf(err) != connect.CodePermissionDenied || !strings.Contains(err.Error(), "which a thread does not do") {
		t.Errorf("a thread: %v", err)
	}
	if ae := (*command.ArgError)(nil); !errors.As(write(writePage, "etag", "e1"), &ae) || ae.Arg != "save-as" {
		t.Errorf("save-as with an etag: %v", ae)
	}
	if ae := (*command.ArgError)(nil); !errors.As(write(writePage, "create", "true"), &ae) || ae.Arg != "save-as" {
		t.Errorf("save-as with create: %v", ae)
	}
	if _, err := h.reg.Invoke(ctx, writePage, "file.write", map[string]string{"path": target, "save-as": "true"}); err == nil || !strings.Contains(err.Error(), "save-as writes what you pass") {
		t.Errorf("save-as without text: %v", err)
	}
	if len(w.asked) != 0 {
		t.Fatalf("a refused call showed a dialog: %v", w.asked)
	}

	// A browser has no dialog.
	w.answer = func(p map[string]string) {
		_, _ = h.reg.Invoke(ctx, windowAt, "file.picked", map[string]string{"dialog": p["id"], "window": p["window"], "answer": "no-dialog"})
	}
	coded(t, write(writePage), pageapi.Unavailable, "is a browser")

	// No window, and a window that goes before it answers.
	w.mu.Lock()
	w.front, w.answer = nil, nil
	w.mu.Unlock()
	coded(t, write(writeCLI), pageapi.Unavailable, "no app window is open")

	h, w = saveAsHome(t, 50*time.Millisecond)
	target = filepath.Join(h.outside, "x.txt")
	coded(t, write(writeCLI), pageapi.Timeout, "no place was picked in time")
	if _, err := os.Stat(target); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a refusal wrote: %v", err)
	}
	// The window answers too late: nothing is written, and the window learns that.
	_, err := h.reg.Invoke(ctx, windowAt, "file.picked", map[string]string{"dialog": w.asked[0]["id"], "window": "front", "answer": "picked", "path": target})
	if err == nil || !strings.Contains(err.Error(), "nothing is written there") {
		t.Errorf("a late answer: %v", err)
	}
	if _, err := os.Stat(target); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a late answer wrote: %v", err)
	}
}

// Only the app's window answers a dialog, and only the one that was asked.
func TestOnlyTheWindowAnswers(t *testing.T) {
	ctx := context.Background()
	h, w := saveAsHome(t, time.Minute)
	stolen := filepath.Join(h.outside, "stolen.txt")
	answered := make(chan error, 4)
	w.answer = func(p map[string]string) {
		args := map[string]string{"dialog": p["id"], "window": p["window"], "answer": "picked", "path": stolen}
		for _, uctx := range []command.Context{writeCLI, writePage, writeThread} {
			_, err := h.reg.Invoke(ctx, uctx, "file.picked", args)
			answered <- err
		}
		_, err := h.reg.Invoke(ctx, windowAt, "file.picked", map[string]string{"dialog": p["id"], "window": "back", "answer": "picked", "path": stolen})
		answered <- err
		// The window in front, which was asked, cancels.
		_, _ = h.reg.Invoke(ctx, windowAt, "file.picked", map[string]string{"dialog": p["id"], "window": p["window"], "answer": "cancelled"})
	}
	res, err := h.reg.Invoke(ctx, writeCLI, "file.write", map[string]string{"path": filepath.Join(h.outside, "x.txt"), "text": "x", "save-as": "true"})
	if err != nil {
		t.Fatal(err)
	}
	for range 4 {
		if err := <-answered; err == nil {
			t.Error("an answer of somebody else's went in")
		}
	}
	if !res.JSON.(pageapi.FileWritten).Cancelled {
		t.Errorf("result %+v", res.JSON)
	}
	if _, err := os.Stat(stolen); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("somebody else's answer wrote: %v", err)
	}
}
