package api

import (
	"slices"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/presence"
)

func dialogClose(id, window string) *v1.UiIntent {
	return &v1.UiIntent{Intent: &v1.UiIntent_ShowView_{ShowView: &v1.UiIntent_ShowView{
		Name: command.ViewDialogClose, Params: map[string]string{"id": id, "window": window, "said": "closed while away"},
	}}}
}

// closes are the ids of the dialog.close intents that e got, in order.
func closes(e *commandtest.Emitter) []string {
	var ids []string
	for _, i := range e.Intents() {
		if v := i.GetShowView(); v.GetName() == command.ViewDialogClose {
			ids = append(ids, v.GetParams()["id"])
		}
	}
	return ids
}

// A window that was away when its dialog closed hears the close again when it comes back, once; a
// window with a stream hears it once, as it happens.
func TestMissedClosesComeBackWithTheWindow(t *testing.T) {
	clients := NewClients(nil)
	inner := &commandtest.Emitter{}
	m, stop := NewMissedCloses(clients, inner)
	defer stop()
	other := clients.Join("w2", presence.Client{})
	defer other()
	clients.Join("w1", presence.Client{})()

	m.Emit(dialogClose("d1", "w1"))
	m.Emit(dialogClose("d2", "w2"))
	m.Emit(&v1.UiIntent{Intent: &v1.UiIntent_ShowView_{ShowView: &v1.UiIntent_ShowView{Name: "thread.move", Params: map[string]string{"window": "w1"}}}})
	if got := closes(inner); len(got) != 2 {
		t.Fatalf("closes sent = %v", got)
	}
	back := clients.Join("w1", presence.Client{})
	defer back()
	if got, want := closes(inner), []string{"d1", "d2", "d1"}; !slices.Equal(got, want) {
		t.Fatalf("closes sent = %v, want %v", got, want)
	}
	clients.Join("w3", presence.Client{})()
	if got := closes(inner); len(got) != 3 {
		t.Fatalf("closes sent after another change = %v", got)
	}
	if n := len(inner.Intents()); n != 4 {
		t.Fatalf("%d intents sent, want 4", n)
	}
}
