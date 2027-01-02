package command_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Removing a workspace asks where the answer cannot offer its undo, and in the window runs at
// once: its folder is put aside in the app's home, the undo brings the workspace and the folder
// back, and once the undo has run out unused the folder goes on to the Trash. workspace.restore
// is that undo's way back, and nobody calls it alone.
func TestWorkspaceRemoveUndo(t *testing.T) {
	for _, tt := range []struct {
		name string
		by   command.Context
		want string // "runs", "question" or "queued"
	}{
		{"the window", window, "runs"},
		{"a page after a click", clicked, "runs"},
		{"the terminal", cli, "question"},
		{"a thread", byThread("s-1"), "queued"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newUndoEnv(t)
			args := map[string]string{"workspace": "Shop"}
			if tt.by.Agent {
				args["reason"] = "to try it"
			}
			res, err := e.reg.Invoke(t.Context(), tt.by, "workspace.remove", args)
			got := "runs"
			switch {
			case asked(err) != nil:
				got = "question"
			case err != nil:
				t.Fatal(err)
			case e.queue.take() != nil:
				got = "queued"
			}
			if got != tt.want {
				t.Fatalf("%s, want %s", got, tt.want)
			}
			if got != "runs" {
				if n := len(e.ws.Snapshot().Workspaces); n != 1 {
					t.Errorf("%d workspaces after a question, want Shop still there", n)
				}
				return
			}
			if res.Undo == nil || res.Undo.Label != "Removed workspace “Shop”" || res.Undo.Class != pageapi.UndoExact {
				t.Fatalf("undo %+v", res.Undo)
			}
		})
	}

	t.Run("the undo brings it back with its folder", func(t *testing.T) {
		e := newUndoEnv(t)
		w := e.ws.Snapshot().Workspaces[0]
		if err := os.WriteFile(filepath.Join(w.ManagedDir, "CLAUDE.md"), []byte("Ship on Fridays.\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		res := e.run(t, window, "workspace.remove", map[string]string{"workspace": "Shop"})
		if held, _ := filepath.Glob(filepath.Join(e.held, "*", w.ID, "CLAUDE.md")); len(held) != 1 {
			t.Fatalf("the folder is not in the app's place: %v", held)
		}
		if in, _ := os.ReadDir(e.trash); len(in) != 0 {
			t.Fatalf("the Trash has %d entries before the undo ran out", len(in))
		}
		ran := e.undo(t, window, res.Undo)
		if len(ran.Done) != 1 || len(ran.Refused) != 0 {
			t.Errorf("ran %+v", ran)
		}
		if s := e.shop(t); s != "r-api,r-web r-web Shop" {
			t.Errorf("shop is %s after the undo", s)
		}
		if back := e.ws.Snapshot().Workspaces[0]; back.ID != w.ID || back.ManagedDir != w.ManagedDir {
			t.Errorf("back as %s at %s, want %s at %s", back.ID, back.ManagedDir, w.ID, w.ManagedDir)
		}
		if b, err := os.ReadFile(filepath.Join(w.ManagedDir, "CLAUDE.md")); err != nil || string(b) != "Ship on Fridays.\n" {
			t.Errorf("its instructions after the undo: %q, %v", b, err)
		}
	})

	t.Run("once the undo has run out, the folder goes to the Trash", func(t *testing.T) {
		e := newUndoEnv(t)
		w := e.ws.Snapshot().Workspaces[0]
		if err := os.WriteFile(filepath.Join(w.ManagedDir, "CLAUDE.md"), []byte("Ship on Fridays.\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		e.run(t, window, "workspace.remove", map[string]string{"workspace": "Shop"})
		e.later = undo.For + time.Second
		e.undos.Sweep(t.Context())
		if b, err := os.ReadFile(filepath.Join(e.trash, w.ID, "CLAUDE.md")); err != nil || string(b) != "Ship on Fridays.\n" {
			t.Errorf("in the Trash: %q, %v", b, err)
		}
		if left, _ := os.ReadDir(e.held); len(left) != 0 {
			t.Errorf("the app's place keeps %d entries", len(left))
		}
	})

	t.Run("a workspace of its name made since", func(t *testing.T) {
		e := newUndoEnv(t)
		res := e.run(t, window, "workspace.remove", map[string]string{"workspace": "Shop"})
		e.run(t, window, "workspace.new", map[string]string{"name": "Shop", "projects": "docs"})
		ran := e.undo(t, window, res.Undo)
		if len(ran.Refused) != 1 || ran.Refused[0].Code != pageapi.Changed || !strings.Contains(ran.Refused[0].Error, "“Shop” was made since") {
			t.Errorf("ran %+v", ran)
		}
		if s := e.shop(t); s != "r-docs r-docs Shop" {
			t.Errorf("shop is %s, want the new one", s)
		}
	})

	t.Run("workspace.restore alone", func(t *testing.T) {
		e := newUndoEnv(t)
		id := e.ws.Snapshot().Workspaces[0].ID
		e.run(t, window, "workspace.remove", map[string]string{"workspace": "Shop"})
		for name, by := range map[string]command.Context{"the window": window, "the terminal": cli, "a thread": byThread("s-1")} {
			_, err := e.reg.Invoke(t.Context(), by, "workspace.restore", map[string]string{"workspace": id}, command.Confirmed(true))
			var absent *command.AbsentError
			if !errors.As(err, &absent) || !absent.Internal {
				t.Errorf("%s: %v", name, err)
			}
		}
		if n := len(e.ws.Snapshot().Workspaces); n != 0 {
			t.Errorf("%d workspaces, want none", n)
		}
	})
}
