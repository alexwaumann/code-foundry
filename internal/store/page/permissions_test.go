package page

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

func (e *env) review(path string, names ...string) PermissionSnapshot {
	e.t.Helper()
	p, err := e.s.ArtifactPermissions(e.t.Context(), path, names)
	if err != nil {
		e.t.Fatal(err)
	}
	return p
}

func decisions(p PermissionSnapshot) []string {
	var out []string
	for _, g := range p.Groups {
		out = append(out, g.Name+"="+g.Decision)
	}
	return out
}

func TestArtifactPermissionReview(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "board.html")
	if _, err := e.s.SetConsent(ctx, path, true); err != nil {
		t.Fatal(err)
	}
	if err := e.s.Record(ctx, "t-a", path, Shown); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.ArtifactPermissions(ctx, path, nil); !errors.Is(err, ErrUnverifiedArtifact) {
		t.Fatalf("show or consent gave identity: %v", err)
	}
	if err := e.s.RecordGeneration(ctx, path, "", nil, "<p>hi</p>"); err != nil {
		t.Fatal(err)
	}
	e.s.o.Bus = bus.New()
	sub := bus.Subscribe[Changed](e.s.o.Bus, 10)
	defer sub.Close()
	p := e.review(path, "threads.read", "background.active", "pr.read")
	if p.ArtifactID == "" || p.Revision == "" || !slices.Equal(decisions(p), []string{"pr.read=ask", "threads.read=ask", "background.active=ask"}) {
		t.Fatalf("review = %+v", p)
	}
	if got := e.review(path); len(got.Groups) != 0 || got.Revision != p.Revision {
		t.Fatalf("review persisted a request: %+v", got)
	}
	change := PermissionChange{ArtifactID: p.ArtifactID, Revision: p.Revision, Allow: []string{"pr.read", "background.active"}, Deny: []string{"threads.read"}}
	saved, err := e.s.SetArtifactPermissions(ctx, path, change)
	if err != nil || saved.Revision == p.Revision {
		t.Fatalf("save = %+v, %v", saved, err)
	}
	change.Revision = saved.Revision
	if got, err := e.s.SetArtifactPermissions(ctx, path, change); err != nil || !reflect.DeepEqual(got, saved) {
		t.Fatalf("unchanged save = %+v, %v", got, err)
	}
	if len(sub.C()) != 1 || (<-sub.C()).Path != p.Path {
		t.Fatal("want exactly one canonical page event")
	}
	if _, err := e.db.Exec("DELETE FROM threads"); err != nil {
		t.Fatal(err)
	}
	e.open()
	link := filepath.Join(e.home, "alias.html")
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	got := e.review(link, "pr.read", "threads.read", "projects.read")
	if got.Revision != saved.Revision || !slices.Equal(decisions(got), []string{"pr.read=allow", "threads.read=deny", "projects.read=ask", "background.active=allow"}) {
		t.Fatalf("after restart: %+v", got)
	}
	revoke := PermissionChange{ArtifactID: p.ArtifactID, Revision: saved.Revision, Deny: []string{"pr.read"}}
	if _, err := e.s.SetArtifactPermissions(ctx, link, revoke); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.SetArtifactPermissions(ctx, path, change); !errors.Is(err, ErrStalePermissions) {
		t.Fatalf("stale prompt: %v", err)
	}
	if got := e.review(path, "pr.read"); !slices.Equal(decisions(got), []string{"pr.read=deny", "threads.read=deny", "background.active=allow"}) {
		t.Fatalf("after revocation: %+v", got)
	}
}

func TestArtifactPermissionBatchRejected(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "board.html")
	if err := e.s.RecordGeneration(ctx, path, "", nil, "<p>hi</p>"); err != nil {
		t.Fatal(err)
	}
	p := e.review(path)
	for _, tt := range []struct {
		name        string
		allow, deny []string
	}{
		{"empty", nil, nil},
		{"unsupported", []string{"pr.read", "secrets.all"}, nil},
		{"plugin only", []string{"terminals.open"}, nil},
		{"duplicate", nil, []string{"pr.read", "pr.read"}},
		{"conflicting", []string{"pr.read"}, []string{"pr.read"}},
		{"operation", []string{"pr.diff"}, nil},
		{"oversized", make([]string, len(artifactGroups)+1), nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			change := PermissionChange{ArtifactID: p.ArtifactID, Revision: p.Revision, Allow: tt.allow, Deny: tt.deny}
			if _, err := e.s.SetArtifactPermissions(ctx, path, change); !errors.Is(err, ErrInvalidArgument) {
				t.Fatalf("save: %v", err)
			}
			request := slices.Concat(tt.allow, tt.deny)
			if len(request) > 0 {
				if _, err := e.s.ArtifactPermissions(ctx, path, request); !errors.Is(err, ErrInvalidArgument) {
					t.Fatalf("request: %v", err)
				}
			}
		})
	}
	if got := e.review(path); !reflect.DeepEqual(got, p) {
		t.Fatalf("partial save: %+v", got)
	}
}

func TestPermissionConcurrentReviews(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "board.html")
	if err := e.s.RecordGeneration(ctx, path, "", nil, "<p>hi</p>"); err != nil {
		t.Fatal(err)
	}
	// Simulate the original identity format before any permission fields.
	dir := e.s.storageDir(real(t, path))
	doc, err := readArtifact(dir)
	if err != nil {
		t.Fatal(err)
	}
	doc.Revision = ""
	if err := writeArtifact(dir, doc); err != nil {
		t.Fatal(err)
	}
	p := e.review(path)
	if next := e.review(path); p.Revision == "" || p.Revision != next.Revision {
		t.Fatal("unstable initial revision")
	}
	answers := make(chan error, 2)
	start := make(chan struct{})
	for _, change := range []PermissionChange{
		{ArtifactID: p.ArtifactID, Revision: p.Revision, Allow: []string{"pr.read", "pr.review"}},
		{ArtifactID: p.ArtifactID, Revision: p.Revision, Deny: []string{"pr.read", "pr.review"}},
	} {
		go func() {
			<-start
			_, err := e.s.SetArtifactPermissions(ctx, path, change)
			answers <- err
		}()
	}
	close(start)
	a, b := <-answers, <-answers
	if a == nil {
		a, b = b, a
	}
	if !errors.Is(a, ErrStalePermissions) || b != nil {
		t.Fatalf("want one winner and one stale result, got %v, %v", a, b)
	}
	if got := e.review(path); len(got.Groups) != 2 || got.Groups[0].Decision != got.Groups[1].Decision {
		t.Fatalf("torn update: %+v", got)
	}
}

func TestPermissionIdentityAcrossWrites(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "board.html")
	before, after := "<p>hi</p>", "<p>updated</p>"
	if err := e.s.RecordGeneration(ctx, path, "", nil, before); err != nil {
		t.Fatal(err)
	}
	p := e.review(path)
	change := PermissionChange{ArtifactID: p.ArtifactID, Revision: p.Revision, Allow: []string{"pr.read"}}
	saved, err := e.s.SetArtifactPermissions(ctx, path, change)
	if err != nil {
		t.Fatal(err)
	}
	change.Revision = saved.Revision
	if err := os.WriteFile(path, []byte(after), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.SetArtifactPermissions(ctx, path, change); !errors.Is(err, ErrUnverifiedArtifact) {
		t.Fatalf("decision on unverified edit: %v", err)
	}
	if err := e.s.RecordGeneration(ctx, path, p.ArtifactID, &before, after); err != nil {
		t.Fatal(err)
	}
	updated := e.review(path)
	if updated.ArtifactID != p.ArtifactID || !reflect.DeepEqual(updated.Groups, saved.Groups) || updated.Revision == saved.Revision {
		t.Fatalf("verified edit: %+v", updated)
	}
	if _, err := e.s.SetArtifactPermissions(ctx, path, change); !errors.Is(err, ErrStalePermissions) {
		t.Fatalf("prompt from before edit: %v", err)
	}
	replacement := e.file(e.home, "next.html")
	if err := os.WriteFile(replacement, []byte(after), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(replacement, path); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.ArtifactPermissions(ctx, path, nil); !errors.Is(err, ErrUnverifiedArtifact) {
		t.Fatalf("replacement: %v", err)
	}
	if err := e.s.RecordGeneration(ctx, path, "", nil, after); err != nil {
		t.Fatal(err)
	}
	fresh := e.review(path)
	if fresh.ArtifactID == p.ArtifactID || len(fresh.Groups) > 0 {
		t.Fatalf("new file inherited permissions: %+v", fresh)
	}
	change.Revision = fresh.Revision
	if _, err := e.s.SetArtifactPermissions(ctx, path, change); !errors.Is(err, ErrStalePermissions) {
		t.Fatalf("mismatched artifact: %v", err)
	}
}
