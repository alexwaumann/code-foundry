package terminal

import (
	"errors"
	"sync"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// Two callers remove the same exited terminal at once (the daemon's shell reaper and a
// close): whichever returns, the removal is announced already, so that a reply made after
// it never comes before what the pages that watch the terminal are told.
func TestRemoveAnnouncedBeforeEitherReturns(t *testing.T) {
	ctx := testCtx(t)
	b := bus.New()
	m := newTestManager(t, Options{Bus: b})
	updates := bus.Subscribe[TerminalUpdated](b, 64)
	defer updates.Close()
	removed := bus.Subscribe[TerminalRemoved](b, 4)
	defer removed.Close()
	term, err := m.Create(ctx, Spec{Argv: []string{"/bin/sh", "-c", "exit 0"}, Cols: 20, Rows: 5})
	if err != nil {
		t.Fatal(err)
	}
	for exited := false; !exited; {
		select {
		case u := <-updates.C():
			exited = u.Terminal.ID == term.ID && u.Terminal.State == StateExited
		case <-ctx.Done():
			t.Fatal("the test ended waiting for the exit")
		}
	}
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			if err := m.Remove(ctx, term.ID); err != nil && !errors.Is(err, ErrNotFound) {
				t.Errorf("Remove = %v", err)
				return
			}
			if len(removed.C()) == 0 {
				t.Error("Remove returned before the removal was announced")
			}
		})
	}
	wg.Wait()
	if n := len(removed.C()); n != 1 {
		t.Errorf("%d removals announced, want 1", n)
	}
}
