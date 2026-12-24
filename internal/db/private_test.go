package db

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

// The database holds every thread's words: a new one and one that an older version left
// readable by others are the user's alone once opened, and so is what SQLite keeps beside it.
func TestOpenKeepsTheDatabaseToTheUser(t *testing.T) {
	for _, tc := range []struct {
		name   string
		before func(t *testing.T, path string)
	}{
		{"new", func(*testing.T, string) {}},
		{"left open to others", func(t *testing.T, path string) {
			db, err := Open(context.Background(), path)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(`CREATE TABLE kept (x)`); err != nil {
				t.Fatal(err)
			}
			// Open, so its log and shared memory stay on disk, as a crash leaves them.
			for _, s := range sidecars {
				if err := os.Chmod(path+s, 0o644); err != nil && !os.IsNotExist(err) {
					t.Fatal(err)
				}
			}
			t.Cleanup(func() { _ = db.Close() })
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "db.sqlite")
			tc.before(t, path)
			db, err := Open(context.Background(), path)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = db.Close() }()
			if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS written (x)`); err != nil {
				t.Fatal(err)
			}
			for _, s := range []string{"", "-wal", "-shm"} {
				fi, err := os.Stat(path + s)
				if err != nil {
					t.Fatal(err)
				}
				if m := fi.Mode().Perm(); m != 0o600 {
					t.Errorf("%s is %v, want -rw-------", filepath.Base(path+s), m)
				}
			}
		})
	}
}
