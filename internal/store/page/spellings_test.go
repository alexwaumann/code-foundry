package page

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/fsx/fsxtest"
	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// One file is one page however its path is spelled: letter case and NFC or NFD names on a
// volume that ignores both.
func TestSpellingsAreOnePage(t *testing.T) {
	ctx := context.Background()
	e := newEnv(t)
	fsxtest.NeedInsensitive(t, e.home)
	report := real(t, e.file(e.home, "Case/Report.html"))
	board := real(t, e.file(e.home, fsxtest.ResumeNFD+"/Board.html"))
	nfc := filepath.Join(e.home, fsxtest.ResumeNFC, "board.html")

	// An owner recorded under one spelling is the file's under the on-disk one.
	if err := e.s.Record(ctx, "t-a", filepath.Join(e.home, "case/report.html"), Written); err != nil {
		t.Fatal(err)
	}
	if a := e.access(report); a.Owner != "t-a" || a.Path != report {
		t.Errorf("owner under the on-disk spelling: %+v; want t-a's, keyed %s", a, report)
	}
	if a := e.access(filepath.Join(e.home, "CASE/REPORT.HTML")); a.Owner != "t-a" || a.Path != report {
		t.Errorf("owner under upper case: %+v", a)
	}

	// Trust and storage given under NFC are the NFD folder's.
	e.changeTrust(nfc, "trust")
	if _, err := e.s.SetStorage(ctx, board, "k", strp("1")); err != nil {
		t.Fatal(err)
	}
	if got, err := e.s.Storage(ctx, nfc); err != nil || got["k"] != "1" {
		t.Errorf("storage under NFC: %v, %v; want k=1", got, err)
	}
	e.changeTrust(board, "untrust")
	if e.access(nfc).Trusted {
		t.Error("revoked under NFD, trusted under NFC")
	}

	// A thread's pages directory spelled in upper case is still the thread's.
	own := e.file(e.pages, "t-b/p.html")
	upper := filepath.Join(filepath.Dir(e.pages), "PAGES", "t-b", "p.html")
	if a := e.access(upper); a.PagesThread != "t-b" || a.Path != real(t, own) {
		t.Errorf("upper-case pages root: %+v; want t-b's", a)
	}
}

// A file renamed only in case keeps its trust and storage: the old key is another
// spelling of the same file.
func TestCaseOnlyRename(t *testing.T) {
	ctx := context.Background()
	e := newEnv(t)
	fsxtest.NeedInsensitive(t, e.home)
	old := e.file(e.home, "cr/Plan.html")
	e.changeTrust(old, "trust")
	if _, err := e.s.SetStorage(ctx, old, "k", strp("1")); err != nil {
		t.Fatal(err)
	}
	renamed := filepath.Join(e.home, "cr", "plan.html")
	if err := os.Rename(old, renamed); err != nil {
		t.Fatal(err)
	}
	if a := e.access(renamed); !a.Trusted || a.Path != real(t, filepath.Dir(renamed))+"/plan.html" {
		t.Errorf("after a case-only rename: %+v; want trusted under plan.html", a)
	}
	if got, err := e.s.Storage(ctx, renamed); err != nil || got["k"] != "1" {
		t.Errorf("storage after a case-only rename: %v, %v", got, err)
	}
	e.changeTrust(renamed, "untrust")
	if _, err := e.s.Storage(ctx, old); !errors.Is(err, ErrRefused) {
		t.Errorf("revoked under the new name, under the old: %v; want ErrRefused", err)
	}
}

// Rows and storage an older daemon kept under the spelling it was given are found at
// read time, and the user's decision now replaces them under every spelling.
func TestRowsUnderOlderSpellings(t *testing.T) {
	ctx := context.Background()
	e := newEnv(t)
	fsxtest.NeedInsensitive(t, e.home)
	board := real(t, e.file(e.home, fsxtest.ResumeNFD+"/Board.html"))
	nfc := filepath.Join(real(t, e.home), fsxtest.ResumeNFC, "board.html")
	lower := filepath.Join(real(t, e.home), fsxtest.ResumeNFD, "board.html")
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO page_owners (path, thread_id, how, first_at, updated_at) VALUES (?, 't-b', 'shown', 5, 5)`, []any{lower}},
	} {
		if _, err := e.db.Exec(q.sql, q.args...); err != nil {
			t.Fatal(err)
		}
	}
	dir := e.s.storageDir(nfc)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := pagestorage.WriteAtomic(filepath.Join(dir, pathFile), []byte(nfc)); err != nil {
		t.Fatal(err)
	}
	if _, err := pagestorage.Set(dir, "k", strp("1"), "page", e.s.o.Log); err != nil {
		t.Fatal(err)
	}
	if err := pagestorage.WriteAtomic(filepath.Join(dir, artifactFile), []byte(`{"id":"OLD","manual":true}`)); err != nil {
		t.Fatal(err)
	}

	a := e.access(board)
	if a.Path != board || !a.Owns("t-b") || !a.Trusted || a.ArtifactID != "OLD" {
		t.Fatalf("older rows: %+v; want t-b's, trusted by the older record, keyed %s", a, board)
	}
	e.gone["t-b"] = true
	if got, err := e.s.Storage(ctx, board); err != nil || got["k"] != "1" {
		t.Fatalf("older storage: %v, %v", got, err)
	}
	if _, err := e.s.SetStorage(ctx, board, "n", strp("2")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(e.s.storageDir(board)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a second storage directory under the on-disk key: %v", err)
	}
	e.open() // Sweep keeps the older spelling's directory: its file is there.
	if got, err := e.s.Storage(ctx, nfc); err != nil || got["n"] != "2" {
		t.Errorf("after a restart: %v, %v", got, err)
	}

	e.changeTrust(board, "untrust")
	for _, p := range []string{board, nfc, lower} {
		if e.access(p).Trusted {
			t.Errorf("trusted under %q after the revoke", p)
		}
	}
	// The record of another file that only looks alike is not this page's.
	other := real(t, e.file(e.home, "Other.html"))
	alike := filepath.Join(real(t, e.home), "other.htm")
	alikeDir := e.s.storageDir(alike)
	if err := os.MkdirAll(alikeDir, 0o700); err != nil {
		t.Fatal(err)
	}
	e.put(filepath.Join(alikeDir, pathFile), alike)
	e.put(filepath.Join(alikeDir, artifactFile), `{"id":"ALIKE","manual":true}`)
	if e.access(other).Trusted {
		t.Errorf("a look-alike record of no file answered for %s", other)
	}
}
