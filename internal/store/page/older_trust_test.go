package page

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// answer keeps what the user once said about the page at path, as a daemon from before
// trust was the only question did.
func (e *env) answer(path string, yes bool) {
	e.t.Helper()
	if _, err := e.db.Exec(`INSERT OR REPLACE INTO page_consent (path, allowed, updated_at) VALUES (?, ?, 5)`, path, yes); err != nil {
		e.t.Fatal(err)
	}
}

// claimed is a page_owners row of before trust records.
func (e *env) claimed(path, thread, how string) {
	e.t.Helper()
	if _, err := e.db.Exec(`INSERT INTO page_owners (path, thread_id, how, first_at, updated_at) VALUES (?, ?, ?, 5, 5)`, path, thread, how); err != nil {
		e.t.Fatal(err)
	}
}

// What an older version kept still decides, until the user does.
func TestOlderTrust(t *testing.T) {
	for _, tt := range []struct {
		name            string
		keep            func(e *env, path string)
		trusted, byUser bool
	}{
		{"nothing", func(*env, string) {}, false, false},
		{"allowed", func(e *env, p string) { e.answer(p, true) }, true, true},
		{"refused", func(e *env, p string) { e.answer(p, false) }, false, false},
		{"an agent wrote it", func(e *env, p string) { e.claimed(p, "t-a", Written) }, true, false},
		{"a thread showed it", func(e *env, p string) { e.claimed(p, "t-a", Shown) }, false, false},
		{"one thread showed it, another wrote it", func(e *env, p string) {
			e.claimed(p, "t-a", Shown)
			e.claimed(p, "t-b", Written)
		}, true, false},
		{"shown and allowed", func(e *env, p string) { e.claimed(p, "t-a", Shown); e.answer(p, true) }, true, true},
		{"an agent wrote it, refused", func(e *env, p string) { e.claimed(p, "t-a", Written); e.answer(p, false) }, false, false},
		{"a removed thread wrote it", func(e *env, p string) { e.claimed(p, "t-a", Written); e.gone["t-a"] = true }, false, false},
		{"created, with a record, refused", func(e *env, p string) {
			e.record(p, `{"id":"OLD","document_id":"D"}`)
			e.answer(p, false)
		}, false, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx := t.Context()
			e := newEnv(t)
			path := real(t, e.file(e.home, "old.html"))
			tt.keep(e, path)
			check := func(when string) {
				t.Helper()
				a := e.access(path)
				if a.Trusted != tt.trusted || a.TrustedByUser != tt.byUser || a.DirectPreview != tt.trusted || (a.ArtifactID != "") != tt.trusted || a.TrustRevision == "" {
					t.Fatalf("%s: %+v", when, a)
				}
				if _, err := e.s.Allow(ctx, path); (err == nil) != tt.trusted || err != nil && !errors.Is(err, ErrRefused) {
					t.Fatalf("%s: %v", when, err)
				}
			}
			check("first")
			before := e.access(path)
			e.open()
			check("after a restart")
			if a := e.access(path); a.ArtifactID != before.ArtifactID || a.DocumentID != before.DocumentID || a.TrustRevision != before.TrustRevision {
				t.Fatalf("unstable: %+v, then %+v", before, a)
			}
			// The user's decision now replaces the older one, both ways.
			for _, action := range []string{"untrust", "trust", "untrust", "trust"} {
				if e.access(path).Trusted == (action == "trust") {
					continue
				}
				if a := e.changeTrust(path, action); a.Trusted != (action == "trust") {
					t.Fatalf("%s: %+v", action, a)
				}
				e.open()
				if a := e.access(path); a.Trusted != (action == "trust") {
					t.Fatalf("%s, after a restart: %+v", action, a)
				}
			}
			// The old data is as it was.
			var answers, owners int
			if err := e.db.QueryRow(`SELECT (SELECT count(*) FROM page_consent WHERE updated_at = 5), (SELECT count(*) FROM page_owners WHERE updated_at = 5)`).Scan(&answers, &owners); err != nil || answers+owners == 0 && tt.name != "nothing" {
				t.Fatalf("rows: %d %d %v", answers, owners, err)
			}
		})
	}
}

// The row that says an agent wrote a page goes with its thread; the trust read from it stays.
func TestOlderTrustOutlivesItsThread(t *testing.T) {
	e := newEnv(t)
	path := real(t, e.file(e.home, "old.html"))
	e.claimed(path, "t-a", Written)
	id := e.access(path).ArtifactID
	if _, err := e.db.Exec(`DELETE FROM threads`); err != nil {
		t.Fatal(err)
	}
	e.open()
	if a := e.access(path); !a.Trusted || a.ArtifactID != id || a.Owner != "" {
		t.Fatalf("after its thread went: %+v", a)
	}
}

// An agent's edit of a page it did not create says nothing about trust, at that time or
// after a restart, whatever the thread did with the page before. It owns it all the same.
func TestEditedPageStaysUntrusted(t *testing.T) {
	e := newEnv(t)
	path := e.file(e.home, "downloaded.html")
	for _, how := range []string{Written, Shown, Written} {
		if err := e.s.Record(t.Context(), "t-a", path, how); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			if a := e.access(path); a.Trusted || a.Owner != "t-a" || a.How() != how {
				t.Fatalf("%s: %+v", how, a)
			}
			e.open()
		}
	}
}

// record keeps text as the trust record of the page at path.
func (e *env) record(path, text string) string {
	e.t.Helper()
	dir := e.s.storageDir(real(e.t, path))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		e.t.Fatal(err)
	}
	e.put(filepath.Join(dir, pathFile), real(e.t, path))
	e.put(filepath.Join(dir, artifactFile), text)
	return filepath.Join(dir, artifactFile)
}
