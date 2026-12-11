package db

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/alexwaumann/code-foundry/internal/model"
)

// Migration 0074 moves every thread on Haiku 4.5 to Sonnet 5.5 and every thread at the
// effort level max to xhigh (model.Current and model.CurrentEffort, so the SQL and the
// registry agree); any other model or level, set or not, stays, and what ran (the usage
// rows, the subagent runs' effort, the context model) is left alone.
func TestThreadModelEffortRetiredMigration(t *testing.T) {
	ctx := context.Background()
	all, err := LoadMigrations(Migrations())
	if err != nil {
		t.Fatal(err)
	}
	before := fstest.MapFS{}
	for _, m := range all {
		if m.Version < 74 {
			before[m.Name] = &fstest.MapFile{Data: []byte(m.SQL)}
		}
	}
	db, err := OpenWith(ctx, filepath.Join(t.TempDir(), "db.sqlite"), before)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()

	tests := []struct{ model, effort, wantModel, wantEffort string }{
		{"claude-4.5-haiku[1m]", "max", "claude-sonnet-5-5[1m]", "xhigh"},
		{"claude-4.5-haiku[1m]", "low", "claude-sonnet-5-5[1m]", "low"},
		{"claude-opus-5-5[1m]", "max", "claude-opus-5-5[1m]", "xhigh"},
		{"claude-haiku-5-5[1m]", "xhigh", "claude-haiku-5-5[1m]", "xhigh"},
		{"claude-sonnet-5-5[1m]", "medium", "claude-sonnet-5-5[1m]", "medium"},
		{"", "", "", ""},
		{"haiku", "high", "haiku", "high"},
		{"claude-haiku-4-5", "Max", "claude-haiku-4-5", "Max"},
	}
	for i, tt := range tests {
		if _, err := db.ExecContext(ctx, `INSERT INTO threads (id, worktree_path, created_at, state, model, effort, context_model)
			VALUES (?, '/w', 1, 4, ?, ?, 'claude-haiku-4-5')`, fmt.Sprintf("s-%d", i), tt.model, tt.effort); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO thread_agent_runs (thread_id, agent_id, claude_session_id, tool_use_id, description, agent_type, model, effort, spawn_depth, background, open, started_at)
		VALUES ('s-0', 'a1', 'c1', '', 'd', 'general-purpose', 'claude-4.5-haiku[1m]', 'max', 1, 0, 0, 0)`); err != nil {
		t.Fatal(err)
	}

	if err := Migrate(ctx, db, Migrations()); err != nil {
		t.Fatal(err)
	}
	for i, tt := range tests {
		var gotModel, gotEffort, ctxModel string
		if err := db.QueryRowContext(ctx, `SELECT model, effort, context_model FROM threads WHERE id = ?`, fmt.Sprintf("s-%d", i)).Scan(&gotModel, &gotEffort, &ctxModel); err != nil {
			t.Fatal(err)
		}
		if gotModel != tt.wantModel || gotModel != model.Current(tt.model) {
			t.Errorf("%q: model %q, want %q", tt.model, gotModel, tt.wantModel)
		}
		if gotEffort != tt.wantEffort || gotEffort != model.CurrentEffort(tt.effort) {
			t.Errorf("%q: effort %q, want %q", tt.effort, gotEffort, tt.wantEffort)
		}
		if ctxModel != "claude-haiku-4-5" {
			t.Errorf("context_model %q, want it kept", ctxModel)
		}
	}
	var runModel, runEffort string
	if err := db.QueryRowContext(ctx, `SELECT model, effort FROM thread_agent_runs WHERE agent_id = 'a1'`).Scan(&runModel, &runEffort); err != nil {
		t.Fatal(err)
	}
	if runModel != "claude-4.5-haiku[1m]" || runEffort != "max" {
		t.Errorf("agent run %q/%q, want it kept", runModel, runEffort)
	}
}
