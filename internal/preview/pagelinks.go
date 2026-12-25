package preview

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// PageFilesPrefix is the route a PageLinks is mounted on.
const PageFilesPrefix = "/page-files/"

// PageLinks gives an open page addresses of files on the disk, for what loads by address: an
// <img>, a <video>, or a script that asks for ranges (the url of a page's read of file.stat).
// An address has a random id, is for one path and one page, and ends when that page closes. It is the
// only credential, as on the media route, since an element sends no header.
//
// Every request opens the file by the rules for pages (PageFiles), so an address gives nothing
// that file.read does not, and what the path leads to by then is checked again. The address of a
// file that the user showed to the page (fsx.GrantOf) serves it while that grant holds.
//
// Unlike the media route (media.go) it sends CORS headers, or a page could show a PDF's
// address and not read it. Any origin may use them: a plugin's page has the origin "null",
// and so has every sandboxed document, so naming it would keep nobody out. What does is the
// id. Only the page that asked has it, no Referer carries it, and an id that is unknown or
// over gets no CORS headers, so a page that guesses cannot tell a wrong one from no server.
type PageLinks struct {
	files *fsx.Reader
	base  string
	log   *slog.Logger

	mu    sync.Mutex
	byID  map[string]pageLink
	byKey map[pageLink]string
}

// pageLink is one address: the path, absolute and cleaned, the page's life, and the grant it
// was given under, if any.
type pageLink struct {
	page  context.Context
	path  string
	grant fsx.Grant
}

// NewPageLinks makes the addresses of files under base, the listener's own address, such as
// http://127.0.0.1:1234.
func NewPageLinks(files *fsx.Reader, base string, log *slog.Logger) *PageLinks {
	return &PageLinks{files: files, base: base, log: log, byID: map[string]pageLink{}, byKey: map[pageLink]string{}}
}

// URL is the address of the file at path (from fsx.Reader.Resolve) until page ends, the same
// one if the page asks again. The revision is in it only so that the page's elements load a
// changed file again; what is served is always the file that is there now. The caller has
// checked that the page may read it.
func (l *PageLinks) URL(page context.Context, path, revision string) (string, error) {
	if err := page.Err(); err != nil {
		return "", err
	}
	link := pageLink{page: fsx.Ungranted(page), path: path, grant: fsx.GrantOf(page)}
	l.mu.Lock()
	id, ok := l.byKey[link]
	if !ok {
		b := make([]byte, 16)
		if _, err := rand.Read(b); err != nil {
			l.mu.Unlock()
			return "", fmt.Errorf("preview: page address: %w", err)
		}
		id = hex.EncodeToString(b)
		l.byID[id], l.byKey[link] = link, id
	}
	l.mu.Unlock()
	if !ok {
		context.AfterFunc(page, func() {
			l.mu.Lock()
			defer l.mu.Unlock()
			delete(l.byID, id)
			delete(l.byKey, link)
		})
	}
	return l.base + PageFilesPrefix + id + "/" + escapeSegment(filepath.Base(path)) + "?revision=" + escapeSegment(revision), nil
}

func (l *PageLinks) lookup(id string) (pageLink, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	link, ok := l.byID[id]
	// AfterFunc runs a moment after the page ends.
	return link, ok && link.page.Err() == nil
}

// ServeHTTP answers GET and HEAD <prefix><id>/<name> with the file, whole or the ranges asked
// (http.ServeContent), and OPTIONS for a page that sends a conditional request. A file that is
// gone or refused now is 404. The ETag is the file's revision. The answer ends when the page
// does, also halfway.
func (l *PageLinks) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	id, name, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, PageFilesPrefix), "/")
	link, ok := l.lookup(id)
	if !ok || name != filepath.Base(link.path) {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Access-Control-Expose-Headers", "Accept-Ranges, Content-Length, Content-Range, ETag")
	h.Set("Cache-Control", "no-store")
	h.Set("Referrer-Policy", "no-referrer")
	switch r.Method {
	case http.MethodGet, http.MethodHead:
	case http.MethodOptions:
		h.Set("Access-Control-Allow-Methods", "GET, HEAD")
		h.Set("Access-Control-Allow-Headers", "Range, If-Range, If-Match, If-None-Match")
		w.WriteHeader(http.StatusNoContent)
		return
	default:
		h.Set("Allow", "GET, HEAD, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	f, c, err := l.files.Granting(link.grant).Open(link.path)
	if err != nil || f == nil {
		if err != nil {
			l.log.Debug("page file refused", "path", link.path, "err", err)
		}
		http.NotFound(w, r)
		return
	}
	defer func() { _ = f.Close() }()
	h.Set("Content-Type", fsx.MIMEOf(f, link.path))
	h.Set("ETag", `"`+c.Revision+`"`)
	// Opened as a document, it may run nothing.
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "sandbox")
	http.ServeContent(w, r, name, c.ModifiedAt, whilePage{f, link.page})
}

// whilePage is f until the page ends.
type whilePage struct {
	io.ReadSeeker
	page context.Context
}

func (f whilePage) Read(p []byte) (int, error) {
	if err := f.page.Err(); err != nil {
		return 0, err
	}
	return f.ReadSeeker.Read(p)
}
