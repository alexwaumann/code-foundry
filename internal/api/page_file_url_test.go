package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// An address from file.stat works for either kind of page until that page closes or, for an
// HTML file, until its trust ends.
func TestFileURLEndsWithThePage(t *testing.T) {
	p := newOperationPages(t)
	if err := os.WriteFile(filepath.Join(p.root, "shot.png"), []byte("pixels"), 0o600); err != nil {
		t.Fatal(err)
	}
	p.mounted.Command, p.file.Resource = "file.stat", "file.stat"
	served := func(url string) bool {
		rec := httptest.NewRecorder()
		p.links.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, url, nil))
		return rec.Code == http.StatusOK && rec.Body.String() == "pixels"
	}
	ended := func(url string) {
		t.Helper()
		for deadline := time.Now().Add(5 * time.Second); served(url); time.Sleep(time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal("the address outlives its page")
			}
		}
	}
	// hold opens the file at path as view, as the window does, and returns what closes it.
	hold := func(path, view string) (*connect.ServerStreamForClient[v1.OpenPageResponse], context.CancelFunc) {
		t.Helper()
		ctx, closeView := context.WithCancel(t.Context())
		stream, err := p.client.page.Open(ctx, connect.NewRequest(&v1.OpenPageRequest{Page: &v1.OpenPageRequest_Html{Html: &v1.OpenHtmlPage{
			Path: path, ArtifactId: p.file.ArtifactId, DocumentId: p.file.DocumentId, ViewId: view,
		}}}))
		if err != nil || !stream.Receive() {
			t.Fatalf("hold: %v", err)
		}
		return stream, closeView
	}
	read := func() [2]string {
		t.Helper()
		var urls [2]string
		data, errs := p.read(`{"path":"~/shot.png"}`)
		for i, err := range errs {
			var out pageapi.FileInfo
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal([]byte(data[i]), &out); err != nil || !served(out.URL) {
				t.Fatalf("page %d got %s: %v", i, data[i], err)
			}
			urls[i] = out.URL
		}
		return urls
	}

	if data, errs := p.read(`{"path":"~/shot.png"}`); errs[0] != nil || errs[1] != nil || strings.Contains(data[1], `"url"`) {
		t.Fatalf("an HTML file nobody holds: %v, %s", errs, data[1])
	}
	p.file.ViewId = "v1"
	_, closeView := hold(p.file.Path, "v1")
	urls := read()
	if urls[0] == urls[1] {
		t.Fatal("two pages share an address")
	}
	closeView()
	ended(urls[1])
	if !served(urls[0]) {
		t.Fatal("closing one page ended another's address")
	}

	// A view held by the page's "~/" path is the one the reads find by its resolved path.
	rel, err := filepath.Rel(p.pages.root, p.file.Path)
	if err != nil {
		t.Fatal(err)
	}
	p.file.ViewId = "v2"
	stream, closeSecond := hold("~/"+rel, "v2")
	defer closeSecond()
	urls = read()
	p.pages.trust(t, p.file.Path, false)
	ended(urls[1])
	if stream.Receive() || connect.CodeOf(stream.Err()) != connect.CodePermissionDenied {
		t.Fatalf("the view of a page that is not trusted: %v", stream.Err())
	}

	p.closeTab()
	ended(urls[0])
}
