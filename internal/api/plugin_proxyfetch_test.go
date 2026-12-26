package api

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
)

// echoUpstream answers "METHOD body" as a teapot, and a client that may reach it.
func echoUpstream(t *testing.T) (string, *proxyfetch.Client) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/big" {
			_, _ = w.Write(make([]byte, proxyfetch.MaxResponseBody+1))
			return
		}
		b, _ := io.ReadAll(r.Body)
		w.Header().Set("X-Test", r.Header.Get("Authorization"))
		w.WriteHeader(http.StatusTeapot)
		_, _ = fmt.Fprintf(w, "%s %s", r.Method, b)
	}))
	t.Cleanup(srv.Close)
	c := proxyfetch.New(proxyfetch.Options{Allow: []netip.AddrPort{netip.MustParseAddrPort(strings.TrimPrefix(srv.URL, "http://"))}})
	t.Cleanup(c.Close)
	return srv.URL, c
}

func TestPluginProxyFetch(t *testing.T) {
	url, client := echoUpstream(t)
	surfaces := plugintest.NewSurfaces()
	surfaces.Mounted = func(instance, binding string) (string, error) {
		if instance != "i-1" || binding != "live" {
			return "", fmt.Errorf("stale: %w", plugin.ErrFailedPrecondition)
		}
		return "hello", nil
	}
	b := bus.New()
	h := NewPage(nil, "", nil).WithPlugins(NewPlugin(plugintest.New(b)).WithSurfaces(surfaces).WithFetch(client))
	window := capability.WithCaller(t.Context(), capability.Caller{Window: true})
	req := func(change func(*v1.FetchPageRequest)) *connect.Request[v1.FetchPageRequest] {
		m := &v1.FetchPageRequest{Page: pluginRef("i-1", "live", 0), Url: url, Method: "POST", Headers: map[string]string{"Authorization": "t"}, Body: []byte("x")}
		change(m)
		return connect.NewRequest(m)
	}
	res, err := h.Fetch(window, req(func(*v1.FetchPageRequest) {}))
	if err != nil {
		t.Fatal(err)
	}
	if m := res.Msg; m.GetStatus() != 418 || m.GetStatusText() != "I'm a teapot" || string(m.GetBody()) != "POST x" || m.GetHeaders()["x-test"] != "t" || m.GetUrl() != url {
		t.Errorf("answer %v", m)
	}
	for name, tc := range map[string]struct {
		change func(*v1.FetchPageRequest)
		code   connect.Code
	}{
		"another document": {func(m *v1.FetchPageRequest) { m.Page = pluginRef("i-1", "old", 0) }, connect.CodeFailedPrecondition},
		"loopback":         {func(m *v1.FetchPageRequest) { m.Url = "http://127.0.0.1:1/" }, connect.CodeInvalidArgument},
		"too big":          {func(m *v1.FetchPageRequest) { m.Url = url + "/big" }, connect.CodeResourceExhausted},
		"unreachable":      {func(m *v1.FetchPageRequest) { m.Url = "http://unreachable.invalid/" }, connect.CodeUnavailable},
		"a cookie":         {func(m *v1.FetchPageRequest) { m.Headers = map[string]string{"Cookie": "a=b"} }, connect.CodeInvalidArgument},
	} {
		if _, err := h.Fetch(window, req(tc.change)); connect.CodeOf(err) != tc.code {
			t.Errorf("%s: %v, want %v", name, err, tc.code)
		}
	}
	bare := NewPage(nil, "", nil).WithPlugins(NewPlugin(plugintest.New(b)).WithSurfaces(surfaces))
	if _, err := bare.Fetch(window, req(func(*v1.FetchPageRequest) {})); connect.CodeOf(err) != connect.CodeUnimplemented {
		t.Errorf("no client: %v", err)
	}
}

// A self-contained page fetches while its path is trusted, as the document it was served. A
// page that only has the marker gets nothing.
func TestArtifactProxyFetch(t *testing.T) {
	ctx := t.Context()
	url, client := echoUpstream(t)
	e := newPageEnv(t)
	h := NewPage(e.store, e.root, client)
	const marked = "<!-- cf:artifact v1 -->"
	file := func(name, html string) string {
		t.Helper()
		path := filepath.Join(e.root, name)
		if err := os.WriteFile(path, []byte(html), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	access := func(path string) *v1.PageAccess {
		t.Helper()
		got, err := h.GetPage(ctx, connect.NewRequest(&v1.GetPageRequest{Path: path}))
		if err != nil {
			t.Fatal(err)
		}
		return got.Msg.GetPage()
	}
	trust := func(path, action string) *v1.PageAccess {
		t.Helper()
		if _, err := e.store.SetTrust(ctx, path, access(path).GetTrustRevision(), action); err != nil {
			t.Fatal(err)
		}
		return access(path)
	}
	fetch := func(what, path, artifact, document string, want connect.Code) {
		t.Helper()
		_, err := h.Fetch(capability.WithCaller(ctx, capability.Caller{Window: true}), connect.NewRequest(&v1.FetchPageRequest{Page: htmlRef(path, artifact, document), Url: url}))
		if (want == 0 && err != nil) || (want != 0 && connect.CodeOf(err) != want) {
			t.Errorf("%s: %v, want code %v", what, err, want)
		}
	}
	const stale, refused = connect.CodeFailedPrecondition, connect.CodePermissionDenied

	created := file("created.html", marked+"made by a thread")
	if err := e.store.RecordCreation(ctx, created); err != nil {
		t.Fatal(err)
	}
	a := access(created)
	fetch("a new page, which is an ordinary one", created, a.GetArtifactId(), a.GetDocumentId(), refused)
	copied := file("copied.html", marked+"from another Mac")
	a = trust(copied, "trust")
	fetch("a page the user trusted", copied, a.GetArtifactId(), a.GetDocumentId(), 0)

	board := file("board.html", marked+"board")
	first := trust(board, "trust")
	fetch("trusted by the user", board, first.GetArtifactId(), first.GetDocumentId(), 0)
	fetch("another page's id", board, a.GetArtifactId(), first.GetDocumentId(), refused)
	plain := file("plain.html", "<p>ordinary</p>")
	ordinary := trust(plain, "trust")
	fetch("not self-contained", plain, ordinary.GetArtifactId(), ordinary.GetDocumentId(), refused)
	untrusted := file("untrusted.html", marked+"board")
	fetch("untrusted, with a trusted page's ids", untrusted, first.GetArtifactId(), first.GetDocumentId(), stale)
	fetch("untrusted, without a document", untrusted, "", "", refused)

	// An edit needs a reload, not another decision.
	file("board.html", marked+"edited")
	fetch("the view of the old bytes", board, first.GetArtifactId(), first.GetDocumentId(), stale)
	edited := access(board)
	if edited.GetArtifactId() != first.GetArtifactId() || edited.GetDocumentId() == first.GetDocumentId() {
		t.Fatalf("after the edit: %v", edited)
	}
	fetch("reloaded after an edit", board, edited.GetArtifactId(), edited.GetDocumentId(), 0)

	trust(board, "untrust")
	fetch("revoked", board, edited.GetArtifactId(), edited.GetDocumentId(), stale)
	fetch("revoked, without a document", board, "", "", refused)
	again := trust(board, "trust")
	fetch("the view from before the revocation", board, edited.GetArtifactId(), edited.GetDocumentId(), stale)
	fetch("trusted again", board, again.GetArtifactId(), again.GetDocumentId(), 0)
}
