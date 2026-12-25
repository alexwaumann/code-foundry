package db

import (
	"context"
	"path/filepath"
	"testing"
	"testing/fstest"
)

// Migration 0079 adds threads.sandboxed: a row written before it starts as its project's
// settings say, as it did.
func TestThreadSandboxedMigrationDefault(t *testing.T) {
	ctx := context.Background()
	all, err := LoadMigrations(Migrations())
	if err != nil {
		t.Fatal(err)
	}
	before := fstest.MapFS{}
	for _, m := range all {
		if m.Version < 79 {
			before[m.Name] = &fstest.MapFile{Data: []byte(m.SQL)}
		}
	}
	db, err := OpenWith(ctx, filepath.Join(t.TempDir(), "db.sqlite"), before)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.ExecContext(ctx, `INSERT INTO threads (id, worktree_path, created_at, state) VALUES ('old', '/w', 1, 4)`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(ctx, db, Migrations()); err != nil {
		t.Fatal(err)
	}
	var sandboxed bool
	if err := db.QueryRowContext(ctx, `SELECT sandboxed FROM threads WHERE id = 'old'`).Scan(&sandboxed); err != nil {
		t.Fatal(err)
	}
	if sandboxed {
		t.Error("a thread from before is sandboxed")
	}
}
