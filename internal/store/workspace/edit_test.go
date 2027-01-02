package workspace

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"testing"
)

// Edit checks every part first: a call with one part refused changes nothing (the record, the
// snapshot and, on disk, the links), and one that passes saves all of its parts together.
func TestEditOneStep(t *testing.T) {
	ctx := context.Background()
	for _, tt := range []struct {
		name string
		e    Edit
		// want is the workspace's name, members and default primary after the call (empty:
		// unchanged); wantErr the refusal.
		wantName, wantPrimary string
		wantMembers           []string
		wantErr               error
	}{
		{name: "nothing", e: Edit{}, wantErr: ErrInvalidArgument},
		{name: "swap and rename", e: Edit{Name: "Store", Remove: []string{"web"}, Add: []string{"docs"}},
			wantName: "Store", wantMembers: []string{"r-api", "r-docs"}, wantPrimary: "r-api"},
		{name: "several out and in", e: Edit{Remove: []string{"web", "r-api"}, Add: []string{"docs"}},
			wantMembers: []string{"r-docs"}, wantPrimary: "r-docs"},
		{name: "the default is one that was added", e: Edit{Add: []string{"docs"}, DefaultPrimary: "docs"},
			wantMembers: []string{"r-api", "r-docs", "r-web"}, wantPrimary: "r-docs"},
		{name: "the default is the workspace", e: Edit{Remove: []string{"web"}, DefaultPrimary: "workspace"},
			wantMembers: []string{"r-api"}, wantPrimary: PrimaryWorkspace},
		{name: "a default that is taken out", e: Edit{Remove: []string{"api"}, DefaultPrimary: "api"}, wantErr: ErrNotFound},
		{name: "added and taken out", e: Edit{Remove: []string{"web"}, Add: []string{"r-web"}}, wantErr: ErrInvalidArgument},
		{name: "taken out twice", e: Edit{Remove: []string{"web", "r-web"}}, wantErr: ErrInvalidArgument},
		{name: "added twice", e: Edit{Add: []string{"docs", "r-docs"}}, wantErr: ErrInvalidArgument},
		{name: "already in", e: Edit{Name: "Store", Add: []string{"web"}}, wantErr: ErrFailedPrecondition},
		{name: "not a member", e: Edit{Add: []string{"docs"}, Remove: []string{"nope"}}, wantErr: ErrNotFound},
		{name: "an unknown project", e: Edit{Remove: []string{"web"}, Add: []string{"nope"}}, wantErr: ErrNotFound},
		{name: "a name that is taken", e: Edit{Name: "OTHER", Add: []string{"docs"}}, wantErr: ErrFailedPrecondition},
		{name: "a root for a synthetic workspace", e: Edit{Add: []string{"docs"}, RootPath: t.TempDir()}, wantErr: ErrInvalidArgument},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newStoreEnv(t)
			w, err := e.m.Create(ctx, CreateOptions{Name: "Shop", Members: []string{"web", "api"}, DefaultPrimary: "web"})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := e.m.Create(ctx, CreateOptions{Name: "Other", Members: []string{"web"}}); err != nil {
				t.Fatal(err)
			}
			before := e.m.Snapshot()
			got, err := e.m.Edit(ctx, "shop", tt.e)
			if tt.wantErr != nil {
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
				if e.m.Snapshot() != before {
					t.Error("a refused edit published a snapshot")
				}
				e.open()
				if saved, _ := e.m.Snapshot().Workspace(w.ID); saved.Name != w.Name || saved.DefaultPrimary != w.DefaultPrimary || !slices.Equal(saved.Members, w.Members) {
					t.Errorf("a refused edit saved %+v", saved)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			wantName := tt.wantName
			if wantName == "" {
				wantName = w.Name
			}
			if got.Name != wantName || got.DefaultPrimary != tt.wantPrimary || !slices.Equal(got.Members, tt.wantMembers) {
				t.Fatalf("edited %+v", got)
			}
			e.open()
			if saved, _ := e.m.Snapshot().Workspace(w.ID); saved.Name != got.Name || saved.DefaultPrimary != got.DefaultPrimary || !slices.Equal(saved.Members, got.Members) {
				t.Errorf("after reopen %+v", saved)
			}
		})
	}
}

// A new root goes with the rest of the edit or not at all: a refused part leaves the links on
// the old root, and a saved edit has them on the new one.
func TestEditRootWithTheRest(t *testing.T) {
	e := newStoreEnv(t)
	ctx := context.Background()
	old, moved := filepath.Join(e.home, "old"), filepath.Join(e.home, "moved")
	write(t, filepath.Join(old, "CLAUDE.md"), "old rules")
	write(t, filepath.Join(moved, "CLAUDE.md"), "new rules")
	w, err := e.m.Create(ctx, CreateOptions{Name: "rooted", RootPath: old, Members: []string{"web"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.m.Create(ctx, CreateOptions{Name: "taken", Members: []string{"web"}}); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(w.ManagedDir, "CLAUDE.md")
	if _, err := e.m.Edit(ctx, w.ID, Edit{RootPath: moved, Name: "taken"}); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("a root with a taken name = %v", err)
	}
	if got := linkTarget(link); got != filepath.Join(realPath(old), "CLAUDE.md") {
		t.Errorf("after a refused edit the link is on %q", got)
	}
	got, err := e.m.Edit(ctx, w.ID, Edit{RootPath: moved, Add: []string{"api"}, DefaultPrimary: "api"})
	if err != nil {
		t.Fatal(err)
	}
	if got.RootPath != realPath(moved) || got.DefaultPrimary != "r-api" || !slices.Equal(got.Members, []string{"r-api", "r-web"}) {
		t.Fatalf("edited %+v", got)
	}
	if got := linkTarget(link); got != filepath.Join(realPath(moved), "CLAUDE.md") {
		t.Errorf("after the edit the link is on %q", got)
	}
}
