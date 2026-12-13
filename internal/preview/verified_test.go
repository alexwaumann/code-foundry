package preview

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/paths"
)

func TestVerifiedPreview(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(home, "report")
	entry := filepath.Join(dir, "index.html")
	write(t, entry, "<h1>disk contents</h1>")
	write(t, filepath.Join(dir, "other.html"), "unrelated")
	g := NewGrants(NewFloor(home, paths.New(filepath.Join(home, ".code-foundry"))))
	grant, err := g.GrantFile(entry)
	if err != nil {
		t.Fatal(err)
	}
	handler := Handler(g, func() (string, string) { return "dark", "#000000" }, slog.Default())
	request := func(url, id string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, url, nil)
		r.Header.Set("Sec-Fetch-Dest", "document")
		if id != "" {
			r.Header.Set(DocumentHeader, id)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	local := URL(grant, "index.html") + "?cf-page=1"
	if w := request(local, "edition"); w.Code != 404 || w.Header().Get(DocumentHeader) != "" {
		t.Fatal("unconfigured verified route succeeded")
	}
	calls := 0
	g.WithVerifiedHTML(func(ctx context.Context, p, id string) ([]byte, error) {
		calls++
		if p != entry {
			t.Fatalf("unexpected path %q", p)
		}
		if id != "edition" {
			return nil, errors.New("stale")
		}
		// Changing the pathname after verification must not change the response.
		write(t, p, "<h1>replaced on disk</h1>")
		return []byte("<!doctype html><html><head></head><body>captured bytes</body></html>"), nil
	})
	for _, target := range []string{local, GrantURL(grant, "index.html", 4141) + "?cf-page=1"} {
		w := request(target, "edition")
		h := w.Header()
		body := w.Body.String()
		if w.Code != 200 || h.Get(DocumentHeader) != "edition" || h.Get("Content-Security-Policy") != "frame-ancestors 'none'" || h.Get("Cache-Control") != "no-store" || h.Get("Referrer-Policy") != "no-referrer" {
			t.Fatalf("bad verified response: %d %v", w.Code, h)
		}
		for _, want := range []string{"captured bytes", "window.__cfDirect=true", "__cfFrame", `content="dark"`} {
			if !strings.Contains(body, want) {
				t.Errorf("missing %s", want)
			}
		}
		if strings.Contains(body, "on disk") || strings.Contains(body, "disk contents") {
			t.Fatal("reopened path")
		}
		if w = request(target, "stale"); w.Code != 412 || w.Header().Get(DocumentHeader) != "" || strings.Contains(w.Body.String(), "on disk") {
			t.Fatal("stale entry was served")
		}
		if w = request(target, ""); w.Code != 200 || w.Header().Get(DocumentHeader) != "" || w.Header().Get("Content-Security-Policy") != CSP || !strings.Contains(w.Body.String(), "on disk") || strings.Contains(w.Body.String(), "window.__cfDirect=true") {
			t.Fatal("ordinary preview policy changed")
		}
	}
	if request(URL(grant, "other.html"), "edition").Code != 404 || calls != 4 {
		t.Fatal("one-file grant was widened")
	}
}
