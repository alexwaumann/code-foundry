package page

import (
	"errors"
	"os"
	"path/filepath"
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
	if first.TrustState != TrustSandbox || first.ArtifactID != "" || first.TrustRevision == "" {
		t.Fatalf("untrusted: %+v", first)
	}
	link := filepath.Join(e.home, "alias.html")
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	if e.access(link).TrustRevision != first.TrustRevision {
		t.Fatal("inconsistent review for alias")
	}
	trusted := e.changeTrust(link, "trust")
	if !trusted.DirectPreview || trusted.TrustState != TrustManual || trusted.Consent != NotAsked || trusted.Allowed() || trusted.ArtifactID == "" || e.s.GeneratedID(ctx, path) != "" {
		t.Fatalf("manual: %+v", trusted)
	}
	e.open()
	if x := e.access(path); x.DocumentID != trusted.DocumentID || x.TrustRevision != trusted.TrustRevision {
		t.Fatalf("restart: %+v", x)
	}
	if _, err := e.s.Allow(ctx, path); !errors.Is(err, ErrRefused) {
		t.Fatalf("inherited legacy access: %v", err)
	}
	if _, err := e.s.SetTrust(ctx, path, first.TrustRevision, "trust"); !errors.Is(err, ErrStaleTrust) {
		t.Fatalf("replayed: %v", err)
	}
	e.changeTrust(path, "allow-bridge")
	if a, err := e.s.Allow(ctx, path); err != nil || a.Owner != "" {
		t.Fatalf("unexpected owner: %+v %v", a, err)
	}
	e.changeTrust(path, "deny-bridge")
	if _, err := e.s.Allow(ctx, path); !errors.Is(err, ErrRefused) {
		t.Fatalf("bridge after denial: %v", err)
	}
	if _, err := e.s.SetTrust(ctx, path, trusted.TrustRevision, "untrust"); !errors.Is(err, ErrStaleTrust) {
		t.Fatalf("stale revoke: %v", err)
	}
	e.changeTrust(path, "allow-bridge")
	off := e.changeTrust(path, "untrust")
	if off.ArtifactID != "" || off.DirectPreview || off.TrustState != TrustSandbox {
		t.Fatalf("off: %+v", off)
	}
	if _, err := e.s.Allow(ctx, path); !errors.Is(err, ErrRefused) {
		t.Fatal(err)
	}
	if _, _, err := e.s.OpenArtifact(ctx, path, trusted.DocumentID); !errors.Is(err, ErrUnverifiedArtifact) {
		t.Fatal(err)
	}
	back := e.changeTrust(path, "trust")
	if back.ArtifactID != trusted.ArtifactID || back.DocumentID == trusted.DocumentID || back.Consent != NotAsked {
		t.Fatalf("unexpected restoration: %+v", back)
	}
}

func TestPageTrustDifferentFiles(t *testing.T) {
	ctx := t.Context()
	for _, change := range []string{"edit", "replacement", "other path", "other decision"} {
		t.Run(change, func(t *testing.T) {
			e := newEnv(t)
			path := e.file(e.home, "board.html")
			rev := e.access(path).TrustRevision
			switch change {
			case "edit":
				if err := os.WriteFile(path, []byte("<p>ok</p>"), 0600); err != nil {
					t.Fatal(err)
				}
			case "replacement":
				if err := os.Rename(e.file(e.home, "other.html"), path); err != nil {
					t.Fatal(err)
				}
			case "other path":
				path = e.file(e.home, "other.html")
			case "other decision":
				e.changeTrust(path, "trust")
				e.changeTrust(path, "untrust")
			}
			if _, err := e.s.SetTrust(ctx, path, rev, "trust"); !errors.Is(err, ErrStaleTrust) {
				t.Fatalf("accepted stale file: %v", err)
			}
			if a := e.access(path); a.ArtifactID != "" || a.TrustRevision == rev {
				t.Fatalf("bad review: %+v", a)
			}
		})
	}
	e := newEnv(t)
	large := e.file(e.home, "big.html")
	if err := os.Truncate(large, MaxArtifactDocument+1); err != nil {
		t.Fatal(err)
	}
	if a := e.access(large); a.TrustRevision != "" || a.TrustState != TrustSandbox {
		t.Fatalf("oversize: %+v", a)
	}
	for path, want := range map[string]error{large: ErrArtifactTooLarge, e.file(e.home, "secret/a.html"): ErrGuarded, e.file(e.home, "a.txt"): ErrInvalidArgument} {
		if _, err := e.s.SetTrust(ctx, path, "unknown", "trust"); !errors.Is(err, want) {
			t.Fatalf("guard %s: %v", path, err)
		}
	}
}

func TestPageTrustSDK(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	path := e.file(e.home, "dashboard.html")
	k := &testKeychain{values: make(map[string]string)}
	e.s.o.Credentials, e.s.o.CredentialMaxBytes = k, 1800
	if err := os.WriteFile(path, []byte(sdkPage), 0600); err != nil {
		t.Fatal(err)
	}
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
	back := e.changeTrust(path, "trust")
	if e.s.CheckArtifactUse(ctx, doc, "pr.read") == nil {
		t.Fatal("old session revived")
	}
	doc.DocumentID = back.DocumentID
	if err := e.s.CheckArtifactUse(ctx, doc, "pr.read"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(sdkPage+" "), 0600); err != nil {
		t.Fatal(err)
	}
	if x := e.access(path); x.TrustHistory != "replace" || x.ArtifactID != "" {
		t.Fatalf("replacement: %+v", x)
	}
	fresh := e.changeTrust(path, "trust")
	if fresh.ArtifactID == a.ArtifactID || len(e.review(path).Groups) != 0 || len(k.values) != 0 {
		t.Fatal("replacement inherited access")
	}
}
