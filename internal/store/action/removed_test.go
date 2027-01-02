package action

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// A removed project's actions come back from the parts of its removal's undo, with their ids,
// once the project is back; one whose name an action made since took stays out. A part is never
// quoted: an action's command may hold a secret.
func TestRestoreRemovedActions(t *testing.T) {
	ctx := context.Background()
	h := newHarness(t)
	deploy := h.create(CreateOptions{ProjectID: "web", Name: "Deploy", Command: "TOKEN=hunter2 ./deploy"})
	lint := h.create(CreateOptions{ProjectID: "web", Name: "Lint", Command: "make lint"})
	var parts []undo.Part
	for _, a := range h.m.ProjectActions("web") {
		parts = append(parts, ActionPart(a))
	}
	web, _ := h.projects.Snapshot().Project("web")

	// The project still there: the event of a removal that an undo overtook takes nothing.
	h.m.ProjectRemoved(ctx, "web")
	if len(h.m.ProjectActions("web")) != 2 {
		t.Fatal("a registered project's actions went")
	}
	if err := h.projects.Unregister(ctx, "web"); err != nil {
		t.Fatal(err)
	}
	h.m.ProjectRemoved(ctx, "web")
	for _, p := range parts {
		a, err := ParseActionPart(p)
		if err != nil {
			t.Fatal(err)
		}
		if got, why := h.m.ActionStands(a); got != undo.AsLeft {
			t.Errorf("%s stands %v (%s)", a.Name, got, why)
		}
		if _, err := h.m.Restore(ctx, a); !errors.Is(err, ErrNotFound) || strings.Contains(err.Error(), "hunter2") {
			t.Errorf("restored into no project: %v", err)
		}
	}

	h.projects.Put(web)
	other := h.create(CreateOptions{ProjectID: "web", Name: "lint", Command: "true"}) // made since, in Lint's name
	for _, p := range parts {
		a, _ := ParseActionPart(p)
		_, err := h.m.Restore(ctx, a)
		switch a.ID {
		case deploy.ID:
			if err != nil {
				t.Errorf("Deploy: %v", err)
			}
		case lint.ID:
			if !errors.Is(err, undo.ErrMoved) || !strings.Contains(err.Error(), "“lint” was made since") {
				t.Errorf("Lint over one made since: %v", err)
			}
		}
	}
	got := h.m.ProjectActions("web")
	if len(got) != 2 || got[0].ID != other.ID || got[1].ID != deploy.ID || got[1].Command != deploy.Command {
		t.Errorf("actions %+v", got)
	}
	if a, _ := ParseActionPart(parts[0]); a.ID == deploy.ID {
		if got, _ := h.m.ActionStands(a); got != undo.AsBefore {
			t.Errorf("a restored action stands %v", got)
		}
	}

	_, err := ParseActionPart(undo.Part{ID: "action:x", Data: []byte(`{"project":"web","action":{"command":"TOKEN=hunter2"`)})
	if err == nil || strings.Contains(err.Error(), "hunter2") {
		t.Errorf("a broken part: %v", err)
	}
}
