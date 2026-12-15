package page

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/proxyfetch/proxyfetchtest"
)

type testKeychain struct {
	values  map[string]string
	onWrite func()
	locked  bool
}

func (k *testKeychain) Get(_ context.Context, owner, ref string) (string, bool, error) {
	v, ok := k.values[owner+"/"+ref]
	return v, ok, nil
}

func (k *testKeychain) Set(_ context.Context, owner, ref, value string) error {
	k.values[owner+"/"+ref] = value
	if f := k.onWrite; f != nil {
		k.onWrite = nil
		f()
	}
	return nil
}

func (k *testKeychain) Delete(_ context.Context, owner, ref string) error {
	if k.locked {
		return errors.New("keychain locked")
	}
	delete(k.values, owner+"/"+ref)
	return nil
}

const sdkPage = "<!-- cf:artifact --><title>Tracker</title>"

func credentialFixture(t *testing.T) (*env, *testKeychain, ArtifactCredentialRequest) {
	t.Helper()
	e := newEnv(t)
	k := &testKeychain{values: make(map[string]string)}
	e.s.o.Credentials, e.s.o.CredentialMaxBytes = k, 1800
	path := e.created("tracker.html", sdkPage)
	p := e.review(path)
	return e, k, ArtifactCredentialRequest{ArtifactDocument: ArtifactDocument{Path: p.Path, ArtifactID: p.ArtifactID, DocumentID: p.DocumentID}, Key: "tracker-token", Revision: p.Revision}
}

func TestArtifactCredentialService(t *testing.T) {
	for _, when := range []string{"queued", "in flight", "external edit"} {
		t.Run(when, func(t *testing.T) {
			ctx := t.Context()
			e, k, q := credentialFixture(t)
			svc := &proxyfetchtest.Service{Owner: "artifact:" + q.ArtifactID, Origin: "https://api.test", Token: "example-token"}
			q.Value = &svc.Token
			q.ServiceOrigin = svc.Origin
			saved, err := e.s.ArtifactCredential(ctx, q)
			if err != nil || saved.ServiceOrigin != svc.Origin {
				t.Fatal(err)
			}
			e.open()
			e.s.o.Credentials, e.s.o.CredentialMaxBytes, e.s.o.Services = k, 1800, svc
			if e.review(q.Path).CredentialServices[q.Key] != svc.Origin {
				t.Fatal("missing service after restart")
			}
			url := svc.Origin + "/items"
			read := ArtifactCredentialRequest{ArtifactDocument: q.ArtifactDocument, Key: q.Key, FetchURL: &url}
			deny := func(req ArtifactCredentialRequest) {
				t.Helper()
				if result, err := e.s.ArtifactCredential(ctx, req); err == nil || result.Response.JSON != "" {
					t.Fatal("unauthorized response")
				}
			}
			for _, mutate := range []func(*ArtifactCredentialRequest){
				func(r *ArtifactCredentialRequest) { r.DocumentID = "other" },
				func(r *ArtifactCredentialRequest) { r.ArtifactID = "other" },
				func(r *ArtifactCredentialRequest) { r.Key = "other" },
				func(r *ArtifactCredentialRequest) { r.Remove = true },
				func(r *ArtifactCredentialRequest) { r.Value = &svc.Token },
				func(r *ArtifactCredentialRequest) { u := "https://other.test/items"; r.FetchURL = &u },
			} {
				req := read
				mutate(&req)
				deny(req)
			}
			if svc.Calls != 0 {
				t.Fatal("invalid request reached service")
			}
			if got, err := e.s.ArtifactCredential(ctx, read); err != nil || got.Response.JSON != `{"count":3}` {
				t.Fatalf("read: %+v %v", got, err)
			}
			revoke := func() {
				if _, err := e.s.ArtifactCredential(ctx, ArtifactCredentialRequest{ArtifactDocument: q.ArtifactDocument, Key: q.Key, Revision: saved.Revision, Remove: true}); err != nil {
					t.Fatal(err)
				}
			}
			switch when {
			case "queued":
				svc.BeforeRead = revoke
			case "in flight":
				svc.BeforeReply = revoke
			case "external edit":
				svc.BeforeReply = func() {
					if err := os.WriteFile(q.Path, []byte(sdkPage+"changed"), 0600); err != nil {
						t.Fatal(err)
					}
				}
			}
			deny(read)
			deny(read)
			if svc.Calls != 2 {
				t.Fatal("retired grant reused")
			}
		})
	}
}

func TestArtifactCredentialOwnership(t *testing.T) {
	e, k, q := credentialFixture(t)
	ctx := t.Context()
	status, err := e.s.ArtifactCredential(ctx, q)
	if err != nil || status.Saved || status.Revision != q.Revision || status.MaxBytes != 1800 {
		t.Fatalf("empty status: %+v, %v", status, err)
	}
	for _, bad := range []string{"", strings.Repeat("a", 1801), "\xff"} {
		q.Value = &bad
		if _, err := e.s.ArtifactCredential(ctx, q); !errors.Is(err, ErrInvalidArgument) {
			t.Fatalf("invalid value: %v", err)
		}
	}
	value := "fixture-value-λ"
	q.Value = &value
	for _, mutate := range []func(*ArtifactCredentialRequest){
		func(r *ArtifactCredentialRequest) { r.Key = "other/token" },
		func(r *ArtifactCredentialRequest) { r.Remove = true },
		func(r *ArtifactCredentialRequest) { r.Revision = "" },
		func(r *ArtifactCredentialRequest) { r.ArtifactID = "other" },
		func(r *ArtifactCredentialRequest) { r.DocumentID = "other" },
		func(r *ArtifactCredentialRequest) { r.Path = e.file(e.home, "other.html") },
	} {
		other := q
		mutate(&other)
		if _, err := e.s.ArtifactCredential(ctx, other); err == nil || len(k.values) != 0 {
			t.Errorf("invalid submission accepted: %v", err)
		}
	}
	saved, err := e.s.ArtifactCredential(ctx, q)
	if err != nil || !saved.Saved || saved.Revision == q.Revision {
		t.Fatalf("save: %+v, %v", saved, err)
	}
	q.Key, q.Revision = "api", saved.Revision
	if _, err := e.s.ArtifactCredential(ctx, q); err != nil {
		t.Fatal(err)
	}
	e.open()
	e.s.o.Credentials, e.s.o.CredentialMaxBytes = k, 1800
	q.Value = nil
	status, err = e.s.ArtifactCredential(ctx, q)
	review := e.review(q.Path)
	if err != nil || !status.Saved || review.Revision != status.Revision || !slices.Equal(review.CredentialKeys, []string{"api", "tracker-token"}) {
		t.Fatalf("restart: %+v, %v", review, err)
	}
	dir := e.s.storageDir(q.Path)
	doc, err := readArtifact(dir)
	if err != nil || len(k.values) != 2 || k.values[filepath.Base(dir)+"/"+doc.Credentials["api"]] != value {
		t.Fatalf("missing key: %v", err)
	}
	b, err := json.Marshal(review)
	if err != nil || strings.Contains(string(b), doc.Credentials["api"]) || strings.Contains(string(b), value) {
		t.Fatal("review exposed private data")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		data, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil || strings.Contains(string(data), value) {
			t.Fatalf("unexpected storage in %s: %v", entry.Name(), err)
		}
	}
}

func TestArtifactCredentialStaleWrites(t *testing.T) {
	e, k, q := credentialFixture(t)
	ctx := t.Context()
	loser, winner := "late", "winner"
	q.Value = &loser
	// Advance the review after the first Keychain write but before its commit.
	k.onWrite = func() {
		next := q
		next.Value = &winner
		if _, err := e.s.ArtifactCredential(ctx, next); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.s.ArtifactCredential(ctx, q); !errors.Is(err, ErrStalePermissions) {
		t.Fatalf("late save: %v", err)
	}
	doc, err := readArtifact(e.s.storageDir(q.Path))
	if err != nil || len(k.values) != 1 || k.values[filepath.Base(e.s.storageDir(q.Path))+"/"+doc.Credentials[q.Key]] != winner {
		t.Fatalf("lost winning value: %v", err)
	}
	q.Value, q.Remove = nil, true
	if _, err := e.s.ArtifactCredential(ctx, q); !errors.Is(err, ErrStalePermissions) {
		t.Fatalf("stale remove: %v", err)
	}
	// An edit while the user saves a key keeps the key: it is the page's.
	q.Revision, q.Remove, q.Value = doc.Revision, false, &loser
	k.onWrite = func() { e.put(q.Path, sdkPage+"edited") }
	if saved, err := e.s.ArtifactCredential(ctx, q); err != nil || !saved.Saved || len(k.values) != 1 {
		t.Fatalf("file changed during save: %v", err)
	}
	q.Value = nil
	if _, err := e.s.ArtifactCredential(ctx, q); !errors.Is(err, ErrUnverifiedArtifact) {
		t.Fatalf("a view of the old bytes: %v", err)
	}
	// A revocation during a save discards it.
	p := e.review(q.Path)
	q.DocumentID, q.Revision, q.Value = p.DocumentID, p.Revision, &winner
	k.onWrite = func() { e.changeTrust(q.Path, "untrust") }
	if _, err := e.s.ArtifactCredential(ctx, q); !errors.Is(err, ErrStalePermissions) || len(k.values) != 1 {
		t.Fatalf("revoked during save: %v, %d keys", err, len(k.values))
	}
}

func TestArtifactCredentialPermissionChange(t *testing.T) {
	e, k, q := credentialFixture(t)
	ctx := t.Context()
	value := "original"
	q.Value = &value
	saved, err := e.s.ArtifactCredential(ctx, q)
	if err != nil {
		t.Fatal(err)
	}
	q.Revision = saved.Revision
	k.onWrite = func() {
		if _, err := e.s.SetArtifactPermissions(ctx, q.Path, PermissionChange{ArtifactID: q.ArtifactID, Revision: q.Revision, Deny: []string{"pr.read"}}); err != nil {
			t.Fatal(err)
		}
	}
	value = "replacement"
	if _, err := e.s.ArtifactCredential(ctx, q); !errors.Is(err, ErrStalePermissions) {
		t.Fatalf("stale replace: %v", err)
	}
	p := e.review(q.Path)
	if !slices.Equal(decisions(p), []string{"pr.read=deny"}) || len(k.values) != 1 {
		t.Fatal("overwrote a permission change or leaked a temporary entry")
	}
	q.Revision = p.Revision
	if _, err := e.s.ArtifactCredential(ctx, q); err != nil {
		t.Fatal(err)
	}
	if len(k.values) != 1 {
		t.Fatal("old value was not retired")
	}
	for _, v := range k.values {
		if v != value {
			t.Fatal("replacement missing")
		}
	}
}

func TestArtifactCredentialEdit(t *testing.T) {
	e, k, q := credentialFixture(t)
	ctx := t.Context()
	value := "first"
	q.Value = &value
	if _, err := e.s.ArtifactCredential(ctx, q); err != nil {
		t.Fatal(err)
	}
	e.replace(q.Path, "<title>Without SDK</title>")
	p := e.review(q.Path)
	if p.ArtifactID != q.ArtifactID || !slices.Equal(p.CredentialKeys, []string{q.Key}) {
		t.Fatal("lost keys on an edit")
	}
	q.Value = nil
	if _, err := e.s.ArtifactCredential(ctx, q); !errors.Is(err, ErrUnverifiedArtifact) {
		t.Fatalf("old document: %v", err)
	}
	q.Revision, q.DocumentID = p.Revision, p.DocumentID
	if _, err := e.s.ArtifactCredential(ctx, q); !errors.Is(err, ErrRefused) {
		t.Fatalf("plain page: %v", err)
	}
	q.Remove = true
	if _, err := e.s.ArtifactCredential(ctx, q); err != nil || len(k.values) != 0 {
		t.Fatalf("host removal: %v", err)
	}
}

// A page in a pages directory has no record until something is saved for it.
func TestArtifactCredentialPagesDirectory(t *testing.T) {
	e := newEnv(t)
	k := &testKeychain{values: make(map[string]string)}
	e.s.o.Credentials, e.s.o.CredentialMaxBytes = k, 1800
	path := e.file(e.pages, "t-a/tracker.html")
	e.put(path, sdkPage)
	p := e.review(path)
	value := "first"
	q := ArtifactCredentialRequest{ArtifactDocument: ArtifactDocument{Path: p.Path, ArtifactID: p.ArtifactID, DocumentID: p.DocumentID}, Key: "token", Revision: p.Revision, Value: &value}
	if _, err := e.s.ArtifactCredential(t.Context(), q); err != nil {
		t.Fatal(err)
	}
	e.open()
	if got := e.review(path); got.ArtifactID != p.ArtifactID || got.DocumentID != p.DocumentID || !slices.Equal(got.CredentialKeys, []string{"token"}) {
		t.Fatalf("after a restart: %+v", got)
	}
}

func TestArtifactCredentialCleanup(t *testing.T) {
	e, k, q := credentialFixture(t)
	ctx := t.Context()
	value := "first"
	q.Value = &value
	saved, err := e.s.ArtifactCredential(ctx, q)
	if err != nil {
		t.Fatal(err)
	}
	k.locked = true
	q.Value, q.Remove, q.Revision = nil, true, saved.Revision
	deleted, err := e.s.ArtifactCredential(ctx, q)
	if err != nil || !deleted.CleanupPending || len(k.values) != 1 || len(e.review(q.Path).CredentialKeys) != 0 {
		t.Fatalf("pending deletion: %+v, %v", deleted, err)
	}
	q.Value, q.Remove, q.Revision = &value, false, deleted.Revision
	if _, err := e.s.ArtifactCredential(ctx, q); err != nil {
		t.Fatal(err)
	}
	k.locked = false
	e.s.Sweep(ctx)
	if len(k.values) != 1 {
		t.Fatal("sweep should delete only retired item")
	}
	id := e.access(q.Path).ArtifactID
	if err := os.Remove(q.Path); err != nil {
		t.Fatal(err)
	}
	e.now = time.Now().Add(SweepAfter - time.Hour)
	e.s.Sweep(ctx)
	if len(k.values) != 1 {
		t.Fatal("deleted a temporarily missing file's credential")
	}
	e.now = e.now.Add(2 * time.Hour)
	k.locked = true
	e.s.Sweep(ctx)
	if len(k.values) != 1 {
		t.Fatal("locked Keychain")
	}
	k.locked = false
	e.s.Sweep(ctx)
	if len(k.values) != 0 {
		t.Fatal("expired cleanup")
	}
	// The trust in the path outlives what the page had stored.
	e.put(q.Path, sdkPage)
	if p := e.review(q.Path); p.ArtifactID != id || len(p.CredentialKeys) != 0 {
		t.Fatalf("back at its path: %+v", p)
	}
}
