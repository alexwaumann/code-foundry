package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// toastLink waits for the toast that f's emitter showed with a button of the caller's, and gives
// its id: what the window answers for.
func toastLink(t *testing.T, f fixture) string {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		for _, in := range f.emit.Intents() {
			if n := in.GetNotify(); n != nil && strings.HasPrefix(n.GetLink(), "answer:") {
				if n.GetLinkLabel() != "Undo" {
					t.Fatalf("button %q, want the caller's Undo", n.GetLinkLabel())
				}
				return strings.TrimPrefix(n.GetLink(), "answer:")
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("no toast with the caller's button")
	return ""
}

// closedIn says whether f's windows were told to take toast id down.
func closedIn(f fixture, id string) bool {
	for _, in := range f.emit.Intents() {
		if v := in.GetShowView(); v != nil && v.GetName() == "notification.toast.close" && v.GetParams()["toast"] == id {
			return true
		}
	}
	return false
}

func TestAToastsButtonTellsItsCallerWhetherItWasPressed(t *testing.T) {
	window := command.Context{Window: true, ActiveView: "threads"}
	post := map[string]string{"title": "Review request withdrawn", "body": "ana on #142", "toast": "true", "action": "Undo"}
	tests := []struct {
		name string
		// do is what the windows (two show the toast) and the caller do once it shows.
		do         func(t *testing.T, f fixture, id string, cancel context.CancelFunc)
		wantAction string
		wantMsg    string
		wantClose  bool
	}{
		{name: "pressed in one window: the others' go", do: func(t *testing.T, f fixture, id string, _ context.CancelFunc) {
			if _, err := f.reg.Invoke(context.Background(), window, "notification.toast.answer", map[string]string{"toast": id, "answer": "pressed"}); err != nil {
				t.Error(err)
			}
		}, wantAction: "pressed", wantMsg: "the user pressed Undo", wantClose: true},
		{name: "gone from every window without a press", do: func(t *testing.T, f fixture, id string, _ context.CancelFunc) {
			for range 2 {
				if _, err := f.reg.Invoke(context.Background(), window, "notification.toast.answer", map[string]string{"toast": id, "answer": "closed"}); err != nil {
					t.Error(err)
				}
			}
		}, wantAction: "closed", wantMsg: "the toast went without a press of Undo"},
		{name: "the caller went: its button goes", do: func(_ *testing.T, _ fixture, _ string, cancel context.CancelFunc) {
			cancel()
		}, wantAction: "closed", wantMsg: "the toast went without a press of Undo", wantClose: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			type answer struct {
				res command.Result
				err error
			}
			done := make(chan answer, 1)
			go func() {
				res, err := f.reg.Invoke(ctx, command.Context{}, "notification.post", post)
				done <- answer{res, err}
			}()
			id := toastLink(t, f)
			tt.do(t, f, id, cancel)
			got := <-done
			if got.err != nil {
				t.Fatal(got.err)
			}
			js, _ := got.res.EncodeJSON()
			if got.res.Message != tt.wantMsg || !strings.Contains(js, `"action":"`+tt.wantAction+`"`) {
				t.Errorf("message %q, JSON %s; want %q and action %s", got.res.Message, js, tt.wantMsg, tt.wantAction)
			}
			if got := closedIn(f, id); got != tt.wantClose {
				t.Errorf("toast taken down in every window = %v, want %v", got, tt.wantClose)
			}
			// An answer after the post stopped waiting changes nothing.
			if res, err := f.reg.Invoke(context.Background(), window, "notification.toast.answer", map[string]string{"toast": id, "answer": "pressed"}); err != nil || !strings.Contains(res.Message, "nobody waits") {
				t.Errorf("late answer: %q, %v", res.Message, err)
			}
		})
	}
}

func TestAToastsButtonIsTheCallersOneLineOnAToast(t *testing.T) {
	f := newFixture(t)
	for _, args := range []map[string]string{
		{"title": "Withdrawn", "action": "Undo"},
		{"title": "Withdrawn", "toast": "true", "action": " "},
		{"title": "Withdrawn", "toast": "true", "action": "Undo\nthis"},
		{"title": "Withdrawn", "toast": "true", "action": strings.Repeat("a", 25)},
		{"title": "Started", "toast": "true", "action": "Undo", "thread": "s-0123456789ab"},
	} {
		if _, err := f.reg.Invoke(t.Context(), command.Context{}, "notification.post", args); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("%v: err = %v, want invalid", args, err)
		}
	}
	// Nobody saw it: closed at once.
	none := newFixture(t)
	none.emit.OpenWindows = 0
	res, err := none.reg.Invoke(t.Context(), command.Context{}, "notification.post", map[string]string{"title": "Withdrawn", "toast": "true", "action": "Undo"})
	if js, _ := res.EncodeJSON(); err != nil || !strings.Contains(js, `"action":"closed"`) || !strings.Contains(js, `"windows":0`) {
		t.Errorf("no window: %s, %v", js, err)
	}
}
