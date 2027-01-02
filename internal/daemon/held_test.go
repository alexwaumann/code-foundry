package daemon

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/held"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// At the start, a held folder that a live undo names stays, and one that none names (a crash
// between putting it aside and recording where) goes to the Trash.
func TestSweepHeld(t *testing.T) {
	home := t.TempDir()
	bin := filepath.Join(home, "trash")
	if err := os.Mkdir(bin, 0o700); err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	place := held.Place{Dir: filepath.Join(home, "held"), Log: log, Trash: func(path string) (string, error) {
		to := filepath.Join(bin, filepath.Base(path))
		return to, os.Rename(path, to)
	}}
	take := func(name string) string {
		dir := filepath.Join(home, "workspaces", name)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		h, err := place.Take(dir)
		if err != nil {
			t.Fatal(err)
		}
		return h
	}
	kept, lost := take("w-kept"), take("w-lost")

	undos := undo.New(undo.Options{DB: dbtest.Open(t), Log: log})
	rec := undos.Recorder(undo.Plan{Command: "workspace.remove", Principal: undo.User, Class: undo.Exact, Label: "Removed workspace “Kept”"})
	ctx := undo.WithRecorder(context.Background(), rec)
	g := workspace.Gone{ID: "w-kept", Name: "Kept", Held: kept}
	if err := undo.RecordPending(ctx, g.Part()); err != nil {
		t.Fatal(err)
	}
	undo.Happened(ctx, g.Part())

	sweepHeld(context.Background(), log, undos, place)
	if !place.Holds(kept) {
		t.Error("the folder that a live undo names went")
	}
	if place.Holds(lost) {
		t.Error("the folder that no undo names stayed")
	}
	if _, err := os.Stat(filepath.Join(bin, "w-lost")); err != nil {
		t.Errorf("not in the Trash: %v", err)
	}
}
