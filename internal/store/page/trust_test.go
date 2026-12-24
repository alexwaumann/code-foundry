package page

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func (e *env) changeTrust(path, action string) Access {
	e.t.Helper()
	a := e.access(path)
	changed, err := e.s.SetTrust(e.t.Context(), path, a.TrustRevision, action)
	if err != nil {
		e.t.Fatalf("%s: %+v %v", action, a, err)
	}
	return changed
}

// trusted is a page with text that the user trusted, by its path.
func (e *env) trusted(rel, text string) string {
	e.t.Helper()
	path := e.file(e.home, rel)
	e.put(path, text)
	e.changeTrust(path, "trust")
	return path
}

func keys(a Access) []string {
	var out []string
	for _, c := range a.Credentials {
		out = append(out, c.Key)
	}
	return out
}

func TestPageTrust(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	path := e.file(e.home, "incoming/report.htm")
	// The thread that showed it lends it nothing.
	if err := e.s.Record(ctx, "t-a", path, Shown); err != nil {
		t.Fatal(err)
	}
	first := e.access(path)
	if first.Trusted || first.ArtifactID != "" || first.TrustRevision == "" || first.TrustHistory != "" {
		t.Fatalf("untrusted: %+v", first)
	}
	if _, err := e.s.Allow(ctx, path); !errors.Is(err, ErrRefused) {
		t.Fatalf("untrusted: %v", err)
	}
	link := filepath.Join(e.home, "alias.html")
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	// Trust is in the path: an edit while the user decides is no reason to ask again.
	e.put(path, "<p>changed during the decision</p>")
	if e.access(link).TrustRevision != first.TrustRevision {
		t.Fatal("inconsistent revision")
	}
	trusted := e.changeTrust(link, "trust")
	if !trusted.DirectPreview || !trusted.Trusted || !trusted.TrustedByUser || trusted.ArtifactID == "" {
		t.Fatalf("trusted: %+v", trusted)
	}
	e.open()
	if x := e.access(path); x.DocumentID != trusted.DocumentID || x.TrustRevision != trusted.TrustRevision {
		t.Fatalf("restart: %+v", x)
	}
	if a, err := e.s.Allow(ctx, path); err != nil || !a.Trusted || a.Owner != "t-a" {
		t.Fatalf("trusted is the whole question: %+v %v", a, err)
	}
	set := func(revision, action string, want error) {
		t.Helper()
		if _, err := e.s.SetTrust(ctx, path, revision, action); !errors.Is(err, want) {
			t.Fatalf("%s: %v", action, err)
		}
	}
	set(first.TrustRevision, "trust", ErrStaleTrust)
	set(trusted.TrustRevision, "trust", ErrStaleTrust)
	set(trusted.TrustRevision, "allow-bridge", ErrInvalidArgument)
	value := "1"
	if _, err := e.s.SetStorage(ctx, path, "k", &value); err != nil {
		t.Fatal(err)
	}
	off := e.changeTrust(path, "untrust")
	if off.Trusted || off.ArtifactID != "" || off.DirectPreview {
		t.Fatalf("off: %+v", off)
	}
	// A click from before the revocation does not undo it.
	set(first.TrustRevision, "trust", ErrStaleTrust)
	set(off.TrustRevision, "untrust", ErrStaleTrust)
	if _, err := e.s.Allow(ctx, path); !errors.Is(err, ErrRefused) {
		t.Fatal(err)
	}
	if _, _, err := e.s.OpenArtifact(ctx, path, trusted.DocumentID); !errors.Is(err, ErrUnverifiedArtifact) {
		t.Fatal(err)
	}
	back := e.changeTrust(path, "trust")
	if back.ArtifactID != trusted.ArtifactID || back.DocumentID == trusted.DocumentID {
		t.Fatalf("not restored: %+v", back)
	}
	if got, err := e.s.Storage(ctx, path); err != nil || got["k"] != "1" {
		t.Fatalf("storage: %v %v", got, err)
	}
}

// That a page is to be left as it is stays with its file, whatever is written to it and through a
// restart, and changes nothing else of what it has.
func TestDismissUpdate(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	path := e.file(e.home, "board.html")
	if _, err := e.s.DismissUpdate(ctx, path); !errors.Is(err, ErrRefused) {
		t.Fatalf("untrusted: %v", err)
	}
	before := e.changeTrust(path, "trust")
	after, err := e.s.DismissUpdate(ctx, path)
	if err != nil || !after.UpdateDismissed {
		t.Fatalf("%+v, %v", after, err)
	}
	if after.TrustRevision != before.TrustRevision || after.DocumentID != before.DocumentID || !after.TrustedByUser {
		t.Fatalf("before %+v, after %+v", before, after)
	}
	e.put(path, "<p>another edit")
	e.open()
	if !e.access(path).UpdateDismissed {
		t.Fatal("forgotten")
	}
	if a, err := e.s.Allow(ctx, path); err != nil || !a.UpdateDismissed {
		t.Fatalf("%+v, %v", a, err)
	}
	if other := e.trusted("other.html", "<p>hi"); e.access(other).UpdateDismissed {
		t.Fatal("another page")
	}
}

func TestPageTrustRefused(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	rev := e.access(e.file(e.home, "board.html")).TrustRevision
	large := e.file(e.home, "big.html")
	if err := os.Truncate(large, MaxArtifactDocument+1); err != nil {
		t.Fatal(err)
	}
	if a := e.access(large); a.TrustRevision != "" || a.Trusted {
		t.Fatalf("oversize: %+v", a)
	}
	for path, want := range map[string]error{e.file(e.home, "other.html"): ErrStaleTrust, large: ErrArtifactTooLarge, e.file(e.home, "secret/a.html"): ErrGuarded, e.file(e.home, "a.txt"): ErrInvalidArgument} {
		if _, err := e.s.SetTrust(ctx, path, rev, "trust"); !errors.Is(err, want) {
			t.Errorf("%s: %v", path, err)
		}
	}
}

// The keys saved for a page come back with its trust, and no view from before does.
func TestPageTrustSDK(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	k := &testKeychain{values: make(map[string]string)}
	e.s.o.Credentials, e.s.o.CredentialMaxBytes = k, 1800
	path := e.trusted("dashboard.html", sdkPage)
	a := e.access(path)
	if !a.ArtifactSDK || a.DirectPreview {
		t.Fatalf("wrong renderer: %+v", a)
	}
	doc := ArtifactDocument{Path: a.Path, ArtifactID: a.ArtifactID, DocumentID: a.DocumentID}
	if err := e.s.CheckArtifactUse(ctx, doc); err != nil {
		t.Fatalf("trust gives the whole API: %v", err)
	}
	value := "fake"
	if _, err := e.s.ArtifactCredential(ctx, ArtifactCredentialRequest{ArtifactDocument: doc, Key: "example", Value: &value, Revision: a.TrustRevision}); err != nil {
		t.Fatal(err)
	}
	saved := func(when string) {
		t.Helper()
		p := e.access(path)
		if p.ArtifactID != a.ArtifactID || !slices.Equal(keys(p), []string{"example"}) || len(k.values) != 1 {
			t.Fatalf("%s: %+v, %d keys", when, p, len(k.values))
		}
		doc.DocumentID = p.DocumentID
		if err := e.s.CheckArtifactUse(ctx, doc); err != nil {
			t.Fatalf("%s: %v", when, err)
		}
	}
	e.replace(path, sdkPage+"<p>edited</p>")
	if err := e.s.CheckArtifactUse(ctx, doc); !errors.Is(err, ErrRefused) {
		t.Fatalf("a view of the old bytes: %v", err)
	}
	saved("after an edit")
	if off := e.changeTrust(path, "untrust"); off.TrustHistory != "restore" || len(off.Credentials) != 0 || len(k.values) != 1 {
		t.Fatalf("did not suspend: %+v", off)
	}
	e.put(path, sdkPage+" ")
	e.changeTrust(path, "trust")
	saved("trusted again after an edit")
	// The same bytes as before the revocation are still another document.
	e.changeTrust(path, "untrust")
	e.changeTrust(path, "trust")
	if e.s.CheckArtifactUse(ctx, doc) == nil {
		t.Fatal("old session revived")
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
