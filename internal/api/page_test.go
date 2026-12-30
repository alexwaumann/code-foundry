package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
	"github.com/alexwaumann/code-foundry/internal/store/page"
)

// pageEnv is a home with pages in every state, and a page store over it with the
// preview's floor: made.html written by t-1, trusted.html and revoked.html the user's,
// shown.html untrusted and shown by t-1, new.html untrusted and no one's,
// pages/t-1/own.html in t-1's pages directory.
type pageEnv struct {
	root  string
	store *page.Store
}

func newPageEnv(t *testing.T) pageEnv {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"made.html", "trusted.html", "revoked.html", "shown.html", "new.html", "notes.txt",
		".code-foundry/pages/t-1/own.html", ".ssh/key.html"} {
		p := filepath.Join(root, f)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("<p>x</p>"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	db := dbtest.Open(t)
	for _, q := range []string{
		`INSERT INTO projects (id, path, name, registered_at) VALUES ('web', '/web', 'web', 0)`,
		`INSERT INTO threads (id, project_id, worktree_path, created_at, state) VALUES ('t-1', 'web', '/web', 1, 4)`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	ctx := context.Background()
	// A view that its window let go ends almost at once, for the tests of what ends with it: the
	// grace for a window that comes back is the store's (TestHoldArtifact).
	s, err := page.New(ctx, page.Options{DB: db, Home: root, PagesRoot: filepath.Join(root, ".code-foundry", "pages"),
		StorageRoot: filepath.Join(root, ".code-foundry", "page-file-storage"), Guarded: testGrants(root).Guarded, HoldGrace: time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	made := filepath.Join(root, "made.html")
	if err := s.RecordCreation(ctx, made); err != nil {
		t.Fatal(err)
	}
	for f, how := range map[string]string{made: page.Written, filepath.Join(root, "shown.html"): page.Shown} {
		if err := s.Record(ctx, "t-1", f, how); err != nil {
			t.Fatal(err)
		}
	}
	e := pageEnv{root: root, store: s}
	for _, f := range []string{"trusted.html", "revoked.html"} {
		e.trust(t, filepath.Join(root, f), true)
	}
	e.trust(t, filepath.Join(root, "revoked.html"), false)
	return e
}

// trust has the user trust the page at path, or stop trusting it.
func (e pageEnv) trust(t *testing.T, path string, on bool) page.Access {
	t.Helper()
	a, err := e.store.Access(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	a, err = e.store.SetTrust(t.Context(), path, a.TrustRevision, map[bool]string{true: "trust", false: "untrust"}[on])
	if err != nil {
		t.Fatal(err)
	}
	return a
}

// artifact is a self-contained page that the user trusted.
func (e pageEnv) artifact(t *testing.T, name, html string) page.Access {
	t.Helper()
	path := filepath.Join(e.root, name)
	if err := os.WriteFile(path, []byte(html), 0o600); err != nil {
		t.Fatal(err)
	}
	return e.trust(t, path, true)
}

func TestPageCreatedByAThread(t *testing.T) {
	e := newPageEnv(t)
	p := filepath.Join(e.root, "new.html")
	ctx := t.Context()
	if err := e.store.RecordCreation(ctx, p); err != nil {
		t.Fatal(err)
	}
	got, err := pageGet(t, e.store, p)
	if err != nil {
		t.Fatal(err)
	}
	if got.ArtifactID == "" || !got.Trusted || got.TrustedByUser {
		t.Fatalf("created: %+v", got)
	}
}

// pageGet is the page.get command over store, as the CLI runs it.
func pageGet(t *testing.T, store command.PageBackend, path string) (command.PageView, error) {
	t.Helper()
	reg := command.NewRegistry()
	if err := command.RegisterPage(reg, store); err != nil {
		t.Fatal(err)
	}
	var view command.PageView
	res, err := reg.Invoke(t.Context(), command.Context{}, "page.get", map[string]string{"path": path})
	if err == nil {
		var b []byte
		if b, err = json.Marshal(res.JSON); err == nil {
			err = json.Unmarshal(b, &view)
		}
	}
	return view, err
}

func TestOpenSendsTheVerifiedDocument(t *testing.T) {
	e := newPageEnv(t)
	ctx := t.Context()
	srv := httptest.NewServer(asWindow(NewPage(e.store, e.root, nil).Route().Handler))
	t.Cleanup(srv.Close)
	c := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
	document := func(path, id string) (*v1.OpenedHtmlPage, error) {
		stream, err := c.Open(ctx, connect.NewRequest(&v1.OpenPageRequest{Page: &v1.OpenPageRequest_Html{Html: &v1.OpenHtmlPage{Path: path, DocumentId: id}}}))
		if err != nil {
			return nil, err
		}
		defer func() { _ = stream.Close() }()
		if !stream.Receive() {
			return nil, stream.Err()
		}
		got := stream.Msg().GetHtml()
		if stream.Receive() || stream.Err() != nil {
			t.Errorf("the document's stream goes on after its one message: %v, %v", stream.Msg(), stream.Err())
		}
		return got, nil
	}
	path := filepath.Join(e.root, "new.html")
	// Empty is a real document.
	for _, text := range []string{"\ufeff<p>résumé 🛠</p>\r\n", ""} {
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		if err := e.store.RecordCreation(ctx, path); err != nil {
			t.Fatal(err)
		}
		p, err := pageGet(t, e.store, path)
		if err != nil || p.DocumentID == "" {
			t.Fatalf("page.get: %+v, %v", p, err)
		}
		res, err := document("~/new.html", p.DocumentID)
		if err != nil {
			t.Fatal(err)
		}
		if res.GetPage().GetDocumentId() != p.DocumentID || res.GetPage().GetArtifactId() != p.ArtifactID || res.ArtifactHtml == nil || string(res.ArtifactHtml) != text {
			t.Fatalf("document: %v", res)
		}
		if _, err := document(p.Path, "another"); connect.CodeOf(err) != connect.CodeFailedPrecondition {
			t.Fatalf("mismatch: %v", err)
		}
		if _, err := document(p.Path, ""); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Fatalf("no document and no view: %v", err)
		}
	}
}

// PreviewFile answers who owns the page and whether it is trusted with the grant; without a
// page store it leaves page unset.
func TestFilesystemPreviewFilePage(t *testing.T) {
	e := newPageEnv(t)
	h := NewFilesystem(e.root, &projectList{}, testGrants(e.root)).WithPages(e.store)
	ctx := context.Background()
	for _, tc := range []struct {
		path            string
		owner           string
		source          v1.PageOwnerSource
		trusted, byUser bool
	}{
		{"made.html", "t-1", v1.PageOwnerSource_PAGE_OWNER_SOURCE_WRITTEN, true, false},
		{".code-foundry/pages/t-1/own.html", "t-1", v1.PageOwnerSource_PAGE_OWNER_SOURCE_PAGES_DIRECTORY, true, false},
		{"trusted.html", "", 0, true, true},
		{"revoked.html", "", 0, false, false},
		{"shown.html", "t-1", v1.PageOwnerSource_PAGE_OWNER_SOURCE_SHOWN, false, false},
		{"new.html", "", 0, false, false},
		{"notes.txt", "", 0, false, false},
	} {
		res, err := h.PreviewFile(ctx, connect.NewRequest(&v1.PreviewFileRequest{Path: filepath.Join(e.root, tc.path)}))
		if err != nil {
			t.Fatalf("%s: %v", tc.path, err)
		}
		p := res.Msg.GetPage()
		if p.GetOwnerThread() != tc.owner || p.GetOwnerSource() != tc.source || p.GetTrusted() != tc.trusted || p.GetTrustedByUser() != tc.byUser {
			t.Errorf("%s: page %v; want %+v", tc.path, p, tc)
		}
		if tc.path == "notes.txt" {
			if !strings.HasSuffix(p.GetUnavailableReason(), "notes.txt is not an .html or .htm file") || strings.HasPrefix(p.GetUnavailableReason(), "invalid") || p.GetPath() != "" {
				t.Errorf("%s: unavailable without a reason or with a path: %v", tc.path, p)
			}
		} else if p.GetPath() != filepath.Join(e.root, tc.path) || p.GetUnavailableReason() != "" {
			t.Errorf("%s: %v", tc.path, p)
		}
	}
	// Every owner, the pages directory's thread first.
	if err := e.store.Record(ctx, "t-1", filepath.Join(e.root, ".code-foundry/pages/t-1/own.html"), page.Shown); err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string][]*v1.PageOwner{
		"made.html":                        {{ThreadId: "t-1", Source: v1.PageOwnerSource_PAGE_OWNER_SOURCE_WRITTEN}},
		".code-foundry/pages/t-1/own.html": {{ThreadId: "t-1", Source: v1.PageOwnerSource_PAGE_OWNER_SOURCE_SHOWN}},
		"trusted.html":                     nil,
	} {
		res, err := h.PreviewFile(ctx, connect.NewRequest(&v1.PreviewFileRequest{Path: filepath.Join(e.root, path)}))
		if err != nil {
			t.Fatal(err)
		}
		p := res.Msg.GetPage()
		if len(p.GetOwners()) != len(want) {
			t.Fatalf("%s: %v; want owners %v", path, p, want)
		}
		for i, o := range want {
			if got := p.GetOwners()[i]; got.GetThreadId() != o.GetThreadId() || got.GetSource() != o.GetSource() {
				t.Errorf("%s: owner %d %v, want %v", path, i, got, o)
			}
		}
	}
	res, err := NewFilesystem(e.root, &projectList{}, testGrants(e.root)).PreviewFile(ctx,
		connect.NewRequest(&v1.PreviewFileRequest{Path: filepath.Join(e.root, "made.html")}))
	if err != nil || res.Msg.Page != nil {
		t.Errorf("no page store: %v, %v; want page unset", res.Msg.GetPage(), err)
	}
}

// PageService serves a trusted page and refuses any other (PermissionDenied), whatever the
// GUI says and whichever thread owns it; a path the preview refuses is never answered for.
func TestPageServiceTrust(t *testing.T) {
	e := newPageEnv(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "ok") }))
	defer upstream.Close()
	ap := netip.MustParseAddrPort(strings.TrimPrefix(upstream.URL, "http://"))
	fetch := proxyfetch.New(proxyfetch.Options{Allow: []netip.AddrPort{ap}})
	defer fetch.Close()
	h := NewPage(e.store, e.root, fetch)
	ctx := context.Background()
	val := "1"
	for _, tc := range []struct {
		path string
		code connect.Code // 0: served
	}{
		{"made.html", 0},
		{".code-foundry/pages/t-1/own.html", 0},
		{"trusted.html", 0},
		{"~/trusted.html", 0},
		{"new.html", connect.CodePermissionDenied},
		{"shown.html", connect.CodePermissionDenied},
		{"revoked.html", connect.CodePermissionDenied},
		{".ssh/key.html", connect.CodePermissionDenied},
		{"notes.txt", connect.CodeInvalidArgument},
		{"missing.html", connect.CodeNotFound},
	} {
		path := tc.path
		if !strings.HasPrefix(path, "~/") {
			path = filepath.Join(e.root, path)
		}
		window, ref := capability.WithCaller(ctx, capability.Caller{Window: true}), htmlRef(path, "", "")
		_, setErr := h.Store(window, connect.NewRequest(&v1.StorePageRequest{Page: ref, Change: &v1.StorePageRequest_Set{Set: &v1.PageStorageSet{Key: "k", Value: &val}}}))
		got, getErr := h.Store(window, connect.NewRequest(&v1.StorePageRequest{Page: ref}))
		res, fetchErr := h.Fetch(window, connect.NewRequest(&v1.FetchPageRequest{Page: ref, Url: upstream.URL}))
		for name, err := range map[string]error{"set": setErr, "get": getErr, "fetch": fetchErr} {
			if code := connect.CodeOf(err); (tc.code == 0 && err != nil) || (tc.code != 0 && code != tc.code) {
				t.Errorf("%s %s: %v, want code %v", tc.path, name, err, tc.code)
			}
		}
		if tc.code == 0 && (got.Msg.GetValues()["k"] != "1" || string(res.Msg.GetBody()) != "ok") {
			t.Errorf("%s: storage %v, fetch %v", tc.path, got.Msg.GetValues(), res.Msg)
		}
	}
	// page.get answers for any page, and refuses what the preview refuses.
	got, err := pageGet(t, e.store, filepath.Join(e.root, "new.html"))
	if err != nil || got.Trusted || got.Path != filepath.Join(e.root, "new.html") {
		t.Errorf("page.get(new) = %+v, %v", got, err)
	}
	if _, err := pageGet(t, e.store, filepath.Join(e.root, ".ssh/key.html")); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("page.get(guarded) = %v", err)
	}
	window := capability.WithCaller(ctx, capability.Caller{Window: true})
	if _, err := NewPage(e.store, e.root, nil).Fetch(window, connect.NewRequest(&v1.FetchPageRequest{Page: htmlRef(filepath.Join(e.root, "trusted.html"), "", ""), Url: upstream.URL})); connect.CodeOf(err) != connect.CodeUnimplemented {
		t.Errorf("no client: %v", err)
	}
}
