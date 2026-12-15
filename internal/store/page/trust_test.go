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

func TestPageTrustReview(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	path := e.file(e.home, "incoming/report.htm")
	if err := e.s.Record(ctx, "t-a", path, Shown); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.SetConsent(ctx, path, true); err != nil {
		t.Fatal(err)
	}
	first := e.access(path)
	if first.TrustState != TrustSandbox || first.ArtifactID != "" || first.TrustRevision == "" || first.TrustHistory != "" {
		t.Fatalf("untrusted: %+v", first)
	}
	link := filepath.Join(e.home, "alias.html")
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	// Trust is in the path: an edit while the user reviews it is no reason to ask again.
	e.put(path, "<p>changed during the review</p>")
	if e.access(link).TrustRevision != first.TrustRevision {
		t.Fatal("inconsistent review")
	}
	trusted := e.changeTrust(link, "trust")
	if !trusted.DirectPreview || trusted.TrustState != TrustManual || trusted.Consent != NotAsked || trusted.Allowed() || trusted.ArtifactID == "" {
		t.Fatalf("manual: %+v", trusted)
	}
	e.open()
	if x := e.access(path); x.DocumentID != trusted.DocumentID || x.TrustRevision != trusted.TrustRevision {
		t.Fatalf("restart: %+v", x)
	}
	if _, err := e.s.Allow(ctx, path); !errors.Is(err, ErrRefused) {
		t.Fatalf("inherited legacy access: %v", err)
	}
	set := func(revision, action string, want error) {
		t.Helper()
		if _, err := e.s.SetTrust(ctx, path, revision, action); !errors.Is(err, want) {
			t.Fatalf("%s: %v", action, err)
		}
	}
	set(first.TrustRevision, "trust", ErrStaleTrust)
	set(trusted.TrustRevision, "trust", ErrStaleTrust)
	set(trusted.TrustRevision, "bless", ErrInvalidArgument)
	e.changeTrust(path, "allow-bridge")
	if a, err := e.s.Allow(ctx, path); err != nil || a.Owner != "" {
		t.Fatalf("unexpected owner: %+v %v", a, err)
	}
	e.changeTrust(path, "deny-bridge")
	if _, err := e.s.Allow(ctx, path); !errors.Is(err, ErrRefused) {
		t.Fatalf("bridge after denial: %v", err)
	}
	set(trusted.TrustRevision, "untrust", ErrStaleTrust)
	e.changeTrust(path, "allow-bridge")
	value := "1"
	if _, err := e.s.SetStorage(ctx, path, "k", &value); err != nil {
		t.Fatal(err)
	}
	off := e.changeTrust(path, "untrust")
	if off.ArtifactID != "" || off.DirectPreview || off.TrustState != TrustSandbox || off.TrustHistory != "restore" {
		t.Fatalf("off: %+v", off)
	}
	// A click from before the revocation does not undo it.
	set(first.TrustRevision, "trust", ErrStaleTrust)
	set(off.TrustRevision, "untrust", ErrStaleTrust)
	set(off.TrustRevision, "allow-bridge", ErrStaleTrust)
	if _, err := e.s.Allow(ctx, path); !errors.Is(err, ErrRefused) {
		t.Fatal(err)
	}
	if _, _, err := e.s.OpenArtifact(ctx, path, trusted.DocumentID); !errors.Is(err, ErrUnverifiedArtifact) {
		t.Fatal(err)
	}
	back := e.changeTrust(path, "trust")
	if back.ArtifactID != trusted.ArtifactID || back.DocumentID == trusted.DocumentID || back.Consent != Allowed {
		t.Fatalf("not restored: %+v", back)
	}
	if got, err := e.s.Storage(ctx, path); err != nil || got["k"] != "1" {
		t.Fatalf("storage: %v %v", got, err)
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
	if a := e.access(large); a.TrustRevision != "" || a.TrustState != TrustSandbox {
		t.Fatalf("oversize: %+v", a)
	}
	for path, want := range map[string]error{e.file(e.home, "other.html"): ErrStaleTrust, large: ErrArtifactTooLarge, e.file(e.home, "secret/a.html"): ErrGuarded, e.file(e.home, "a.txt"): ErrInvalidArgument} {
		if _, err := e.s.SetTrust(ctx, path, rev, "trust"); !errors.Is(err, want) {
			t.Errorf("%s: %v", path, err)
		}
	}
	// A thread's page has its threads' bridge, not an answer of its own.
	made := e.created("made.html", "<p>hi</p>")
	if _, err := e.s.SetTrust(ctx, made, e.access(made).TrustRevision, "allow-bridge"); !errors.Is(err, ErrInvalidArgument) {
		t.Errorf("bridge of a thread's page: %v", err)
	}
}

func TestPageTrustSDK(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	path := e.file(e.home, "dashboard.html")
	k := &testKeychain{values: make(map[string]string)}
	e.s.o.Credentials, e.s.o.CredentialMaxBytes = k, 1800
	e.put(path, sdkPage)
	a := e.changeTrust(path, "trust")
	if !a.ArtifactSDK || a.DirectPreview {
		t.Fatalf("wrong renderer: %+v", a)
	}
	if _, err := e.s.SetTrust(ctx, path, a.TrustRevision, "allow-bridge"); !errors.Is(err, ErrInvalidArgument) {
		t.Fatal(err)
	}
	doc := ArtifactDocument{Path: a.Path, ArtifactID: a.ArtifactID, DocumentID: a.DocumentID}
	if err := e.s.CheckArtifactUse(ctx, doc, "pr.read"); !errors.Is(err, ErrRefused) {
		t.Fatalf("privileged on trust: %v", err)
	}
	allowed, err := e.s.SetArtifactPermissions(ctx, path, PermissionChange{ArtifactID: a.ArtifactID, Revision: a.TrustRevision, Allow: []string{"pr.read"}})
	if err != nil {
		t.Fatal(err)
	}
	value := "fake"
	if _, err := e.s.ArtifactCredential(ctx, ArtifactCredentialRequest{ArtifactDocument: doc, Key: "example", Value: &value, Revision: allowed.Revision}); err != nil {
		t.Fatal(err)
	}
	saved := func(when string) {
		t.Helper()
		p := e.review(path)
		if p.ArtifactID != a.ArtifactID || !slices.Equal(decisions(p), []string{"pr.read=allow"}) || !slices.Equal(p.CredentialKeys, []string{"example"}) || len(k.values) != 1 {
			t.Fatalf("%s: %+v, %d keys", when, p, len(k.values))
		}
		doc.DocumentID = p.DocumentID
		if err := e.s.CheckArtifactUse(ctx, doc, "pr.read"); err != nil {
			t.Fatalf("%s: %v", when, err)
		}
	}
	e.replace(path, sdkPage+"<p>edited</p>")
	if err := e.s.CheckArtifactUse(ctx, doc, "pr.read"); !errors.Is(err, ErrRefused) {
		t.Fatalf("a view of the old bytes: %v", err)
	}
	saved("after an edit")
	active, stop, err := e.s.BeginArtifactUse(ctx, doc, "pr.read")
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	if off := e.changeTrust(path, "untrust"); off.TrustHistory != "restore" || active.Err() == nil || len(k.values) != 1 {
		t.Fatalf("did not suspend: %+v", off)
	}
	if _, err := e.s.ArtifactPermissions(ctx, path, nil); !errors.Is(err, ErrUnverifiedArtifact) {
		t.Fatal(err)
	}
	e.put(path, sdkPage+" ")
	e.changeTrust(path, "trust")
	saved("trusted again after an edit")
	// The same bytes as before the revocation are still another document.
	e.changeTrust(path, "untrust")
	e.changeTrust(path, "trust")
	if e.s.CheckArtifactUse(ctx, doc, "pr.read") == nil {
		t.Fatal("old session revived")
	}
}
