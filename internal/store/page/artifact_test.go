package page

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func (e *env) put(path, text string) {
	e.t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		e.t.Fatal(err)
	}
}

// replace is an atomic save: another file renamed onto path.
func (e *env) replace(path, text string) {
	e.t.Helper()
	next := filepath.Join(e.outside, "save")
	e.put(next, text)
	if err := os.Rename(next, path); err != nil {
		e.t.Fatal(err)
	}
}

// created is a page with text that a thread's agent created, by its path.
func (e *env) created(rel, text string) string {
	e.t.Helper()
	path := e.file(e.home, rel)
	e.put(path, text)
	if err := e.s.RecordCreation(e.t.Context(), path); err != nil {
		e.t.Fatal(err)
	}
	return path
}

// earlier is a self-contained page that a thread's agent created before Code Foundry stopped taking
// new ones: its record does not say that it is an ordinary one.
func (e *env) earlier(rel, text string) string {
	e.t.Helper()
	path := e.created(rel, text)
	real, err := e.s.Resolve(path)
	if err != nil {
		e.t.Fatal(err)
	}
	e.s.storeMu.Lock()
	defer e.s.storeMu.Unlock()
	dir, key, doc, err := e.s.record(e.t.Context(), real)
	if err != nil || !doc.Ordinary {
		e.t.Fatalf("%+v, %v", doc, err)
	}
	doc.Ordinary = false
	if err := e.s.saveArtifact(dir, key, doc); err != nil {
		e.t.Fatal(err)
	}
	return path
}

func (e *env) document(path string) string {
	e.t.Helper()
	_, body, err := e.s.OpenArtifact(e.t.Context(), path, e.access(path).DocumentID)
	if err != nil {
		e.t.Fatal(err)
	}
	return string(body)
}

// edits are the ways a page changes without Code Foundry's help.
var edits = []struct {
	name string
	do   func(e *env, path, text string)
}{
	{"shell write", (*env).put},
	{"atomic save", (*env).replace},
	{"deleted and created again", func(e *env, path, text string) {
		e.t.Helper()
		if err := os.Remove(path); err != nil {
			e.t.Fatal(err)
		}
		if _, err := e.s.Access(e.t.Context(), path); !errors.Is(err, ErrNotFound) {
			e.t.Fatalf("gone: %v", err)
		}
		e.put(path, text)
	}},
	{"gone for months", func(e *env, path, text string) {
		e.t.Helper()
		if err := os.Remove(path); err != nil {
			e.t.Fatal(err)
		}
		e.now = time.Now().Add(3 * SweepAfter)
		e.open()
		e.open()
		e.put(path, text)
	}},
	{"created again by an agent", func(e *env, path, text string) {
		e.t.Helper()
		e.replace(path, text)
		if err := e.s.RecordCreation(e.t.Context(), path); err != nil {
			e.t.Fatal(err)
		}
	}},
}

func TestTrustSurvivesEdits(t *testing.T) {
	for _, how := range []struct {
		name   string
		byUser bool
		page   func(e *env) string
	}{
		{"created by a thread", false, func(e *env) string { return e.created("a.html", "<p>hi</p>") }},
		{"in a pages directory", false, func(e *env) string { return e.file(e.pages, "t-a/deep/a.html") }},
		{"trusted by hand", true, func(e *env) string { return e.trusted("a.html", "<p>hi</p>") }},
	} {
		for _, edit := range edits {
			t.Run(how.name+"/"+edit.name, func(t *testing.T) {
				t.Parallel()
				e := newEnv(t)
				path := how.page(e)
				first := e.access(path)
				if !first.Trusted || first.TrustedByUser != how.byUser || first.ArtifactID == "" || !first.DirectPreview {
					t.Fatalf("before: %+v", first)
				}
				edit.do(e, path, "<p>edited</p>")
				got := e.access(path)
				if !got.Trusted || got.TrustedByUser != how.byUser || got.ArtifactID != first.ArtifactID || !got.DirectPreview || got.TrustRevision != first.TrustRevision {
					t.Fatalf("after: %+v\nbefore: %+v", got, first)
				}
				// The edition only makes the open view load the new bytes.
				if got.DocumentID == "" || got.DocumentID == first.DocumentID || e.document(path) != "<p>edited</p>" {
					t.Fatalf("edition: %+v", got)
				}
				if _, _, err := e.s.OpenArtifact(t.Context(), path, first.DocumentID); !errors.Is(err, ErrUnverifiedArtifact) {
					t.Fatalf("stale view: %v", err)
				}
				e.open()
				if x := e.access(path); x.DocumentID != got.DocumentID || !x.Trusted {
					t.Fatalf("after a restart: %+v", x)
				}
			})
		}
	}
}

func TestRevokedTrustSticks(t *testing.T) {
	for _, how := range []string{"created", "manual", "pages directory"} {
		for _, edit := range edits {
			t.Run(how+"/"+edit.name, func(t *testing.T) {
				t.Parallel()
				ctx := t.Context()
				e := newEnv(t)
				var path string
				switch how {
				case "created":
					path = e.created("a.html", "<p>hi</p>")
				case "manual":
					path = e.file(e.home, "a.html")
					e.changeTrust(path, "trust")
				default:
					path = e.file(e.pages, "t-a/a.html")
				}
				first := e.access(path)
				e.changeTrust(path, "untrust")
				edit.do(e, path, "<p>edited</p>")
				for _, act := range []func() error{
					func() error { return e.s.RecordCreation(ctx, path) },
					func() error { return e.s.Record(ctx, "t-a", path, Shown) },
					func() error { return e.s.Record(ctx, "t-a", path, Written) },
					func() error { e.answer(real(t, path), true); return nil },
					func() error { e.open(); return nil },
				} {
					if err := act(); err != nil {
						t.Fatal(err)
					}
					if a := e.access(path); a.Trusted || a.ArtifactID != "" || a.DirectPreview {
						t.Fatalf("trusted again: %+v", a)
					}
					if _, err := e.s.Storage(ctx, path); !errors.Is(err, ErrRefused) {
						t.Fatalf("an owner brought the bridge back: %v", err)
					}
				}
				// Only the user lifts it, and the page is the one it was.
				if a := e.changeTrust(path, "trust"); a.ArtifactID != first.ArtifactID || a.TrustedByUser != first.TrustedByUser {
					t.Fatalf("restored: %+v\nfirst: %+v", a, first)
				}
			})
		}
	}
}

// Opening, showing or writing over a file says nothing about trust.
func TestNothingElseGrantsTrust(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	trusted := e.created("trusted.html", "<p>hi</p>")
	inPages := e.file(e.pages, "t-a/report.html")
	loose := e.file(e.pages, "loose.html")
	removed := e.file(e.pages, "t-gone/a.html")
	e.gone["t-gone"] = true
	linked := e.file(e.home, "linked.html")
	if err := os.Symlink(linked, filepath.Join(e.pages, "t-a", "link.html")); err != nil {
		t.Fatal(err)
	}
	copied, moved := filepath.Join(e.home, "copy.html"), filepath.Join(e.home, "moved.html")
	e.put(copied, "<p>hi</p>")
	if err := os.Rename(inPages, moved); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{copied, moved, loose, removed, linked, filepath.Join(e.pages, "t-a", "link.html")} {
		for _, how := range []string{Shown, Written} {
			if err := e.s.Record(ctx, "t-a", path, how); err != nil {
				t.Fatal(err)
			}
		}
		a := e.access(path)
		if a.Trusted || a.ArtifactID != "" || a.DocumentID != "" || a.DirectPreview || a.ArtifactSDK {
			t.Errorf("%s is trusted: %+v", path, a)
		}
		if _, _, err := e.s.OpenArtifact(ctx, path, e.access(trusted).DocumentID); !errors.Is(err, ErrUnverifiedArtifact) {
			t.Errorf("%s opened with another page's document: %v", path, err)
		}
	}
	for path, want := range map[string]error{e.file(e.home, "secret/a.html"): ErrGuarded, e.file(e.home, "a.txt"): ErrInvalidArgument, filepath.Join(e.home, "none.html"): ErrNotFound} {
		if err := e.s.RecordCreation(ctx, path); !errors.Is(err, want) {
			t.Errorf("created %s: %v", path, err)
		}
	}
}

func TestTrustFollowsTheCanonicalPath(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	path := e.created("board.html", "<p>hi</p>")
	id := e.access(path).ArtifactID
	link := filepath.Join(e.home, "alias.html")
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	if a := e.access(link); a.ArtifactID != id {
		t.Fatalf("a symlink to the page: %+v", a)
	}
	if err := os.Remove(link); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(e.file(e.home, "other.html"), link); err != nil {
		t.Fatal(err)
	}
	if a := e.access(link); a.ArtifactID != "" {
		t.Fatalf("a retargeted symlink: %+v", a)
	}
	// The ability to write cf.storage cannot replace the host's record, and a
	// removed thread's surviving page is still trusted.
	if err := e.s.Record(ctx, "t-a", path, Written); err != nil {
		t.Fatal(err)
	}
	value := `{"id":"fake"}`
	if _, err := e.s.SetStorage(ctx, path, artifactFile, &value); err != nil {
		t.Fatal(err)
	}
	if _, err := e.db.Exec("DELETE FROM threads"); err != nil {
		t.Fatal(err)
	}
	e.gone["t-a"] = true
	e.open()
	if a := e.access(path); a.ArtifactID != id || a.Owner != "" {
		t.Fatalf("after thread deletion and restart: %+v", a)
	}
	// Unreadable trust is none, and cannot be lifted to some.
	e.put(filepath.Join(e.s.storageDir(real(t, path)), artifactFile), "{")
	if a := e.access(path); a.ArtifactID != "" || a.Trusted || a.TrustRevision != "" {
		t.Fatalf("invalid record: %+v", a)
	}
	if err := e.s.RecordCreation(ctx, path); err == nil {
		t.Fatal("created over an invalid record")
	}
}

// Records written while trust was bound to a file's bytes, or by capability, keep their
// trust, also for a page that lost it because the bytes changed. What they say of single
// capabilities no longer counts; a refusal of the bridge does. Reading rewrites none.
func TestRecordsFromBefore(t *testing.T) {
	const identity = `"id":"OLD","file":"1:2:3:4","digest":"aaaa","size":9`
	for _, tt := range []struct {
		name, record    string
		trusted, byUser bool
	}{
		{"first format", `{` + identity + `}`, true, false},
		{"created", `{` + identity + `,"document_id":"D","revision":"R","decisions":{"pr.read":true,"pr.review":false}}`, true, false},
		{"by hand, the bridge never asked", `{"manual":true,` + identity + `,"document_id":"D","revision":"R"}`, true, true},
		{"by hand, the bridge allowed", `{"manual":true,"bridge":1,` + identity + `,"document_id":"D","sdk":false,"revision":"R"}`, true, true},
		{"by hand, the bridge refused", `{"manual":true,"bridge":2,` + identity + `,"document_id":"D","revision":"R"}`, false, false},
		{"revoked", `{"manual":true,"suspended":true,` + identity + `,"document_id":"D","revision":"R"}`, false, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			path := e.file(e.home, "old.html")
			record := e.record(path, tt.record)
			e.open()
			a := e.access(path)
			if a.Trusted != tt.trusted || a.TrustedByUser != tt.byUser || (a.ArtifactID == "OLD") != tt.trusted || a.DirectPreview != tt.trusted || a.TrustRevision == "" {
				t.Fatalf("access: %+v", a)
			}
			if got, err := os.ReadFile(record); err != nil || string(got) != tt.record {
				t.Fatalf("rewritten on read: %s %v", got, err)
			}
			if !tt.trusted {
				if a := e.changeTrust(path, "trust"); a.ArtifactID != "OLD" || !a.Trusted {
					t.Fatalf("trusted again: %+v", a)
				}
			}
		})
	}
}
