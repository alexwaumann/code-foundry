package db

import (
	"context"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/alexwaumann/code-foundry/internal/model"
)

// Migration 0072 moves every thread on a retired model to its replacement (model.Current,
// so the SQL and the registry agree); a thread on a listed model, on no model, or on any
// other name keeps it, and what ran (the usage rows, the context model) is left alone.
func TestThreadModelsRetiredMigration(t *testing.T) {
	ctx := context.Background()
	all, err := LoadMigrations(Migrations())
	if err != nil {
		t.Fatal(err)
	}
	before := fstest.MapFS{}
	for _, m := range all {
		if m.Version < 72 {
			before[m.Name] = &fstest.MapFile{Data: []byte(m.SQL)}
		}
	}
	db, err := OpenWith(ctx, filepath.Join(t.TempDir(), "db.sqlite"), before)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()

	tests := []struct{ model, want string }{
		{"claude-opus-4-8[1m]", "claude-opus-5-5[1m]"},
		{"claude-opus-4-7[1m]", "claude-opus-5-5[1m]"},
		{"claude-sonnet-5[1m]", "claude-sonnet-5-5[1m]"},
		{"claude-sonnet-4-6[1m]", "claude-sonnet-5-5[1m]"},
		{"claude-opus-5-5[1m]", "claude-opus-5-5[1m]"},
		{"claude-4.5-haiku[1m]", "claude-4.5-haiku[1m]"},
		{"", ""},
		{"opus", "opus"},
		{"claude-opus-4-8", "claude-opus-4-8"},
	}
	// Every retired model is covered, each with the registry's replacement.
	for old, repl := range model.Retired() {
		tests = append(tests, struct{ model, want string }{old, repl})
	}
	for i, tt := range tests {
		if _, err := db.ExecContext(ctx, `INSERT INTO threads (id, worktree_path, created_at, state, model, context_model)
			VALUES (?, '/w', 1, 4, ?, 'claude-opus-4-8')`, threadID(i), tt.model); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO thread_usage (thread_id, model, tier, speed, day, requests, input, output, cache_read, cache_write_5m, cache_write_1h)
		VALUES (?, 'claude-opus-4-8', '', '', '2026-12-01', 1, 1, 1, 0, 0, 0)`, threadID(0)); err != nil {
		t.Fatal(err)
	}

	if err := Migrate(ctx, db, Migrations()); err != nil {
		t.Fatal(err)
	}
	for i, tt := range tests {
		var got, ctxModel string
		if err := db.QueryRowContext(ctx, `SELECT model, context_model FROM threads WHERE id = ?`, threadID(i)).Scan(&got, &ctxModel); err != nil {
			t.Fatal(err)
		}
		if got != tt.want || got != model.Current(tt.model) {
			t.Errorf("%q: model %q, want %q", tt.model, got, tt.want)
		}
		if ctxModel != "claude-opus-4-8" {
			t.Errorf("%q: context_model %q, want it kept", tt.model, ctxModel)
		}
	}
	var usage string
	if err := db.QueryRowContext(ctx, `SELECT model FROM thread_usage WHERE thread_id = ?`, threadID(0)).Scan(&usage); err != nil || usage != "claude-opus-4-8" {
		t.Errorf("thread_usage model %q, %v; want it kept", usage, err)
	}
}

func threadID(i int) string { return "s-" + string(rune('a'+i)) }
