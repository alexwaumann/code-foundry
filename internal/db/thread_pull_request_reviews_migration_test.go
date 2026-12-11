package db

import (
	"context"
	"path/filepath"
	"testing"
	"testing/fstest"
)

// Migration 0073 adds thread_pull_request_reviews: on a database with links, no link is a
// review and every link stays as it was; a review row goes with its thread.
func TestThreadPullRequestReviewsMigration(t *testing.T) {
	ctx := context.Background()
	all, err := LoadMigrations(Migrations())
	if err != nil {
		t.Fatal(err)
	}
	before := fstest.MapFS{}
	for _, m := range all {
		if m.Version < 73 {
			before[m.Name] = &fstest.MapFile{Data: []byte(m.SQL)}
		}
	}
	db, err := OpenWith(ctx, filepath.Join(t.TempDir(), "db.sqlite"), before)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.ExecContext(ctx, `INSERT INTO threads (id, worktree_path, created_at, state, created_worktree)
		VALUES ('s1', '/w', 1, 4, 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO thread_pull_requests (thread_id, slug, number, url, linked_at, source, via_thread_id, head)
		VALUES ('s1', 'o/r', 5, 'https://github.com/o/r/pull/5', 7, 'branch', '', 'feat')`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(ctx, db, Migrations()); err != nil {
		t.Fatal(err)
	}
	var reviews int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM thread_pull_request_reviews`).Scan(&reviews); err != nil || reviews != 0 {
		t.Errorf("reviews = %d, %v; want none", reviews, err)
	}
	var source, head string
	var linked int64
	if err := db.QueryRowContext(ctx, `SELECT source, head, linked_at FROM thread_pull_requests WHERE thread_id = 's1'`).
		Scan(&source, &head, &linked); err != nil || source != "branch" || head != "feat" || linked != 7 {
		t.Errorf("link = %q %q %d, %v; want it as it was", source, head, linked, err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO thread_pull_request_reviews (thread_id, url, head_sha, reviewed_at)
		VALUES ('s1', 'https://github.com/o/r/pull/5', 'abc', 9)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM threads WHERE id = 's1'`); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM thread_pull_request_reviews`).Scan(&reviews); err != nil || reviews != 0 {
		t.Errorf("reviews after the thread's delete = %d, %v; want none", reviews, err)
	}
}
