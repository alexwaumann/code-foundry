package api

import (
	"context"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/workspace/workspacetest"
)

func TestWorkspaceRecordsAndErrorCodes(t *testing.T) {
	fake := workspacetest.New(bus.New())
	h := NewWorkspace(fake)
	ctx := context.Background()
	w, err := h.Create(ctx, command.CreateWorkspaceParams{Name: "shop", Members: []string{"web", "api"}})
	if err != nil {
		t.Fatal(err)
	}
	if w.GetId() != "w-1" || len(w.GetMembers()) != 2 || w.GetMembers()[0] != "api" || w.GetDefaultPrimary() != "web" ||
		w.GetManagedDir() != "/workspaces/w-1" || w.GetCreatedAt() == nil {
		t.Fatalf("Create = %v", w)
	}
	if _, err := h.Create(ctx, command.CreateWorkspaceParams{Name: "SHOP", Members: []string{"x"}}); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("Create duplicate: %v", err)
	}
	if _, err := h.Edit(ctx, "nope", command.EditWorkspaceParams{Add: []string{"lib"}}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("Edit of a missing workspace: %v", err)
	}
	ed, err := h.Edit(ctx, "shop", command.EditWorkspaceParams{Name: "store", Remove: []string{"web"}, Add: []string{"lib"}, DefaultPrimary: "lib"})
	if err != nil || ed.GetName() != "store" || len(ed.GetMembers()) != 2 || ed.GetDefaultPrimary() != "lib" {
		t.Fatalf("Edit = %v, %v", ed, err)
	}
	if err := h.Remove(ctx, "w-1"); err != nil {
		t.Fatal(err)
	}
	list, err := h.List(ctx)
	if err != nil || len(list) != 0 {
		t.Fatalf("List = %v, %v", list, err)
	}
	want := []string{"Create shop", "Create SHOP", "Edit nope +lib", "Edit shop name=store -web +lib primary=lib", "Remove w-1"}
	if got := fake.Calls(); len(got) != len(want) {
		t.Fatalf("calls = %q", got)
	} else {
		for i := range want {
			if got[i] != want[i] {
				t.Errorf("call %d = %q, want %q", i, got[i], want[i])
			}
		}
	}
}
