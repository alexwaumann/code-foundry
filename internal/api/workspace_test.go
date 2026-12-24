package api

import (
	"context"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/bus"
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
	if _, err := h.AddProject(ctx, "shop", "lib"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.AddProject(ctx, "nope", "lib"); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("AddProject to a missing workspace: %v", err)
	}
	rr, err := h.RemoveProject(ctx, "shop", "web")
	if err != nil || len(rr.GetMembers()) != 2 || rr.GetDefaultPrimary() != "api" {
		t.Fatalf("RemoveProject = %v, %v", rr, err)
	}
	rn, err := h.Rename(ctx, "w-1", "store")
	if err != nil || rn.GetName() != "store" {
		t.Fatalf("Rename = %v, %v", rn, err)
	}
	sp, err := h.SetDefaultPrimary(ctx, "store", "api")
	if err != nil || sp.GetDefaultPrimary() != "api" {
		t.Fatalf("SetDefaultPrimary = %v, %v", sp, err)
	}
	if err := h.Remove(ctx, "w-1"); err != nil {
		t.Fatal(err)
	}
	list, err := h.List(ctx)
	if err != nil || len(list) != 0 {
		t.Fatalf("List = %v, %v", list, err)
	}
	want := []string{"Create shop", "Create SHOP", "AddProject shop lib", "AddProject nope lib", "RemoveProject shop web",
		"Rename w-1 store", "SetDefaultPrimary store api", "Remove w-1"}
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
