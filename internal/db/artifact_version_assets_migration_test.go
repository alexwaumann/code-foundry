package db

import (
	"context"
	"path/filepath"
	"testing"
	"testing/fstest"
)

// Migration 0080 adds the files beside a page to artifact_versions: a version kept before it has
// none, and none missing, so that it opens as it did.
func TestArtifactVersionAssetsMigrationDefault(t *testing.T) {
	ctx := context.Background()
	all, err := LoadMigrations(Migrations())
	if err != nil {
		t.Fatal(err)
	}
	before := fstest.MapFS{}
	for _, m := range all {
		if m.Version < 80 {
			before[m.Name] = &fstest.MapFile{Data: []byte(m.SQL)}
		}
	}
	db, err := OpenWith(ctx, filepath.Join(t.TempDir(), "db.sqlite"), before)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	for _, q := range []string{
		`INSERT INTO artifacts (id, kind, created_at, updated_at, saved, current_version, last_version) VALUES ('a-1', 'page', 1, 1, 1, 1, 1)`,
		`INSERT INTO artifact_versions (artifact_id, number, created_at, size, files) VALUES ('a-1', 1, 1, 3, '[{"name":"p.html","size":3,"mode":420,"sha256":"x"}]')`,
	} {
		if _, err := db.ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if err := Migrate(ctx, db, Migrations()); err != nil {
		t.Fatal(err)
	}
	var assets string
	var missing int
	if err := db.QueryRowContext(ctx, `SELECT assets, assets_missing FROM artifact_versions WHERE artifact_id = 'a-1'`).Scan(&assets, &missing); err != nil {
		t.Fatal(err)
	}
	if assets != "[]" || missing != 0 {
		t.Errorf("a version from before keeps %s, %d missing", assets, missing)
	}
}
