package preview

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/paths"
)

type linkEnv struct {
	t     *testing.T
	links *PageLinks
	home  string
	srv   *httptest.Server
}

func newLinkEnv(t *testing.T) *linkEnv {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	e := &linkEnv{t: t, home: home}
	e.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { e.links.ServeHTTP(w, r) }))
	t.Cleanup(e.srv.Close)
	e.links = NewPageLinks(PageFiles(home, paths.New(filepath.Join(home, ".code-foundry")), nil), e.srv.URL, slog.New(slog.DiscardHandler))
	return e
}

func (e *linkEnv) write(rel, text string) string {
	e.t.Helper()
	path := filepath.Join(e.home, rel)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		e.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		e.t.Fatal(err)
	}
	return path
}

func (e *linkEnv) url(page context.Context, path string) string {
	e.t.Helper()
	u, err := e.links.URL(page, path, "r1")
	if err != nil {
		e.t.Fatal(err)
	}
	return u
}

func (e *linkEnv) ask(method, url string, header ...string) (*http.Response, string) {
	e.t.Helper()
	req, err := http.NewRequestWithContext(e.t.Context(), method, url, nil)
	if err != nil {
		e.t.Fatal(err)
	}
	for i := 0; i < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		e.t.Fatal(err)
	}
	return resp, string(body)
}

func TestPageLinksRequests(t *testing.T) {
	e := newLinkEnv(t)
	url := e.url(t.Context(), e.write("a b#1.pdf", "0123456789"))
	if !strings.HasSuffix(url, "/a%20b%231.pdf?revision=r1") {
		t.Errorf("url = %s", url)
	}
	id := strings.Split(strings.TrimPrefix(url, e.srv.URL+PageFilesPrefix), "/")[0]
	for _, tt := range []struct {
		name, method, url string
		header            []string
		status            int
		body              string
		open              bool // it has CORS headers
	}{
		{"whole", "GET", url, nil, 200, "0123456789", true},
		{"without the revision", "GET", strings.TrimSuffix(url, "?revision=r1"), nil, 200, "0123456789", true},
		{"a range", "GET", url, []string{"Range", "bytes=2-4"}, 206, "234", true},
		{"the end", "GET", url, []string{"Range", "bytes=-3"}, 206, "789", true},
		{"past the end", "GET", url, []string{"Range", "bytes=20-"}, 416, "invalid range: failed to overlap\n", true},
		{"a range of another revision", "GET", url, []string{"Range", "bytes=2-4", "If-Range", `"old"`}, 200, "0123456789", true},
		{"only another revision", "GET", url, []string{"If-Match", `"old"`}, 412, "", true},
		{"head", "HEAD", url, nil, 200, "", true},
		{"preflight", "OPTIONS", url, []string{"Origin", "null", "Access-Control-Request-Headers", "if-match"}, 204, "", true},
		{"a write", "POST", url, nil, 405, "method not allowed\n", true},
		{"another name", "GET", e.srv.URL + PageFilesPrefix + id + "/b.pdf", nil, 404, "404 page not found\n", false},
		{"no name", "GET", e.srv.URL + PageFilesPrefix + id, nil, 404, "404 page not found\n", false},
		{"below the name", "GET", strings.TrimSuffix(url, "?revision=r1") + "/x", nil, 404, "404 page not found\n", false},
		{"an unknown id", "GET", strings.Replace(url, id, strings.Repeat("0", len(id)), 1), nil, 404, "404 page not found\n", false},
		{"preflight of an unknown id", "OPTIONS", strings.Replace(url, id, strings.Repeat("0", len(id)), 1), nil, 404, "404 page not found\n", false},
		{"no id", "GET", e.srv.URL + PageFilesPrefix, nil, 404, "404 page not found\n", false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			resp, body := e.ask(tt.method, tt.url, tt.header...)
			if resp.StatusCode != tt.status || body != tt.body {
				t.Errorf("%d %q, want %d %q", resp.StatusCode, body, tt.status, tt.body)
			}
			if open := resp.Header.Get("Access-Control-Allow-Origin") == "*"; open != tt.open {
				t.Errorf("CORS headers %v, want %v", open, tt.open)
			}
			if resp.Header.Get("Access-Control-Allow-Credentials") != "" {
				t.Error("it allows credentials")
			}
		})
	}
}

// What is served is what is at the path at that moment, by the rules for pages.
func TestPageLinksFollowThePath(t *testing.T) {
	e := newLinkEnv(t)
	path := e.write("page.html", "<script>1</script>")
	url := e.url(t.Context(), path)
	resp, _ := e.ask("GET", url)
	first := resp.Header.Get("ETag")
	for name, want := range map[string]string{
		"Content-Type": "text/html", "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff",
		"Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
	} {
		if got := resp.Header.Get(name); !strings.HasPrefix(got, want) {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	if err := os.Rename(e.write("next", "new"), path); err != nil {
		t.Fatal(err)
	}
	if resp, body := e.ask("GET", url); body != "new" || first == "" || resp.Header.Get("ETag") == first {
		t.Errorf("after a replace: %q, ETag %s, was %s", body, resp.Header.Get("ETag"), first)
	}
	for _, to := range []string{e.write(".ssh/id", "key"), e.write(".code-foundry/daemon.token", "key"), "/etc/hosts", e.home, filepath.Join(e.home, "gone")} {
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(to, path); err != nil {
			t.Fatal(err)
		}
		if resp, body := e.ask("GET", url); resp.StatusCode != http.StatusNotFound {
			t.Errorf("a link to %s: %d %q", to, resp.StatusCode, body)
		}
	}
}

func TestPageLinksEndWithThePage(t *testing.T) {
	e := newLinkEnv(t)
	path := e.write("clip.mp4", strings.Repeat("x", 8<<20))
	page, closePage := context.WithCancel(t.Context())
	url, other := e.url(page, path), e.url(t.Context(), path)
	if again := e.url(page, path); again != url {
		t.Errorf("one page got two addresses: %s and %s", url, again)
	}
	if url == other {
		t.Error("two pages share an address")
	}

	req, err := http.NewRequestWithContext(t.Context(), "GET", url, nil)
	if err != nil {
		t.Fatal(err)
	}
	half, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = half.Body.Close() }()
	if _, err := io.ReadFull(half.Body, make([]byte, 1000)); err != nil {
		t.Fatal(err)
	}
	closePage()
	if rest, err := io.ReadAll(half.Body); err == nil {
		t.Errorf("an answer went on after the page closed: %d more bytes", len(rest))
	}
	if resp, _ := e.ask("GET", url); resp.StatusCode != http.StatusNotFound || resp.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("after the page closed: %d", resp.StatusCode)
	}
	if resp, _ := e.ask("HEAD", other); resp.StatusCode != http.StatusOK {
		t.Errorf("another page's: %d", resp.StatusCode)
	}
	if _, err := e.links.URL(page, path, "r1"); !errors.Is(err, context.Canceled) {
		t.Errorf("a closed page got an address: %v", err)
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(time.Millisecond) {
		e.links.mu.Lock()
		ids, keys := len(e.links.byID), len(e.links.byKey)
		e.links.mu.Unlock()
		if ids == 1 && keys == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d ids and %d keys are left, want the open page's", ids, keys)
		}
	}
}
