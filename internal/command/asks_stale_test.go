package command_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
)

// The card of a restart or a stop says the deed in its title, and what it costs under it. Its
// yes holds to the unsaved text that it named: text of another file by then would be lost by a
// yes that never mentioned it, so nothing is done and the question is put again with that file's
// name. The user's own dialog asks again too; the CLI's --yes asked about nothing.
func TestRestartAskedAgainForUnsavedTextSince(t *testing.T) {
	ctx := context.Background()
	home, _ := os.UserHomeDir()
	held := unsaved.New(nil)
	edit := func(name string) {
		t.Helper()
		if _, err := held.Edit(filepath.Join(home, "src", name), "", "x", ""); err != nil {
			t.Fatal(err)
		}
	}
	edit("a.go")
	var restarts, stops atomic.Int32
	u := &commandtest.Update{Current: &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_IDLE}}
	threads := &commandtest.Thread{Others: []*v1.Thread{{Id: "s-w", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_BUSY}}}
	reg := newAppRegistry(t, u, threads, command.AppDeps{Unsaved: held,
		Restart: func() { restarts.Add(1) }, Stop: func() error { stops.Add(1); return nil }})
	q := &userQueue{}
	reg.SetUserQueue(q)

	if _, err := reg.Invoke(ctx, byThread("s-1"), "app.restart", map[string]string{"reason": "to load the new build"}); err != nil {
		t.Fatal(err)
	}
	a := q.take()
	if a == nil {
		t.Fatal("nothing asked")
	}
	if a.Title != "Restart Code Foundry?" || a.Summary != "Restart Code Foundry" ||
		!strings.HasPrefix(a.Note, "The unsaved text of ~/src/a.go is lost. ") || !strings.Contains(a.Note, "will be cut off. Threads keep their history") {
		t.Errorf("the card: %q / %q / %q", a.Title, a.Summary, a.Note)
	}

	edit("b.go")
	// The queue checks before it carries the yes out, so that the answer says it was put again.
	if re, err := reg.Recheck(ctx, "s-1", *a.Call); err != nil || re == nil || !strings.Contains(re.Note, "~/src/b.go") {
		t.Fatalf("checked before the yes is carried out: %+v, %v", re, err)
	}
	_, err := reg.CarryOut(ctx, "s-1", *a.Call)
	var again *request.AskAgain
	if !errors.As(err, &again) {
		t.Fatalf("a yes after b.go has unsaved text: %v", err)
	}
	if restarts.Load() != 0 {
		t.Fatal("it restarted")
	}
	if n := again.Ask.Note; !strings.HasPrefix(n, "The unsaved text of 2 files is lost: ~/src/a.go, ~/src/b.go.") || again.Ask.Title != "Restart Code Foundry?" {
		t.Errorf("asked again: %q / %q", again.Ask.Title, n)
	}
	if re, err := reg.Recheck(ctx, "s-1", *again.Ask.Call); err != nil || re != nil {
		t.Fatalf("the yes to the new question covers it: %+v, %v", re, err)
	}
	if _, err := reg.CarryOut(ctx, "s-1", *again.Ask.Call); err != nil || restarts.Load() != 1 {
		t.Fatalf("the yes to the new question: %v, %d restarts", err, restarts.Load())
	}

	// The user's own dialog, as the window answers it.
	_, err = reg.Invoke(ctx, command.Context{}, "app.restart", nil)
	var ce *command.ConfirmError
	if !errors.As(err, &ce) || ce.Bind["asked-unsaved"] == "" {
		t.Fatalf("the user's question: %v", err)
	}
	if ce.Message != "Restart Code Foundry?" || ce.Detail != "This is cut off or lost:\n- 1 thread is working or waits for you\n- Unsaved text in a.go and b.go" {
		t.Errorf("the user's question lost its words: %q", ce.Text())
	}
	edit("c.go")
	_, err = reg.Invoke(ctx, command.Context{}, "app.restart", ce.Bind, command.Confirmed(true))
	if !errors.As(err, &ce) || !strings.Contains(ce.Detail, "Unsaved text in a.go, b.go and c.go") || restarts.Load() != 1 {
		t.Fatalf("a yes to the dialog after c.go has unsaved text: %v, %d restarts", err, restarts.Load())
	}
	if _, err := reg.Invoke(ctx, command.Context{}, "app.restart", ce.Bind, command.Confirmed(true)); err != nil || restarts.Load() != 2 {
		t.Fatalf("the yes to the dialog put again: %v, %d restarts", err, restarts.Load())
	}
	edit("d.go")
	if _, err := reg.Invoke(ctx, command.Context{}, "app.restart", nil, command.Yes("cli")); err != nil || restarts.Load() != 3 {
		t.Fatalf("--yes: %v, %d restarts", err, restarts.Load())
	}

	// A stop is held the same way.
	if _, err := reg.Invoke(ctx, byThread("s-1"), "daemon.stop", nil); err != nil {
		t.Fatal(err)
	}
	a = q.take()
	if a.Title != "Stop the daemon?" || !strings.Contains(a.Note, "is lost, unless a window that shows it stays open until the daemon starts again: ~/src/a.go") ||
		!strings.HasSuffix(a.Note, "It stays off until you press Start in the app.") {
		t.Errorf("the stop's card: %q / %q", a.Title, a.Note)
	}
	edit("e.go")
	if _, err := reg.CarryOut(ctx, "s-1", *a.Call); !errors.As(err, &again) || stops.Load() != 0 {
		t.Fatalf("a stop's yes after e.go has unsaved text: %v, %d stops", err, stops.Load())
	}
}
