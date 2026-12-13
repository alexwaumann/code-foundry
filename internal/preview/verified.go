package preview

import (
	"context"
	"net/http"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// DocumentHeader selects one verified edition of the HTML entry. The
// native view requires this header on the response too. The ID is public.
// It confers no authority to read pages outside the existing preview grant.
const DocumentHeader = "X-Code-Foundry-Document"

// WithVerifiedHTML attaches the page store before either listener starts.
func (g *Grants) WithVerifiedHTML(read func(context.Context, string, string) ([]byte, error)) {
	g.verifiedHTML = read
}

// The grant has already passed the file and directory guards. Serve the
// bytes captured during verification, never a second read from the path.
// A subresource, iframe, or ordinary browser request keeps the old policy.
func serveVerified(w http.ResponseWriter, r *http.Request, g *Grants, path, id string, paint Paint) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "frame-ancestors 'none'")
	if g.verifiedHTML == nil || r.Method != http.MethodGet || len(id) > 128 || r.Header.Get("Range") != "" {
		http.NotFound(w, r)
		return
	}
	doc, err := g.verifiedHTML(r.Context(), path, id)
	if err != nil || len(doc) > maxPainted {
		http.Error(w, "Page changed. Refresh the preview.", http.StatusPreconditionFailed)
		return
	}
	mime := contentType(path, doc[:min(len(doc), fsx.BinarySniff)])
	if !strings.HasPrefix(mime, "text/html") {
		http.NotFound(w, r)
		return
	}
	var tag []byte
	if paint != nil && r.URL.Query().Get(ThemedParam) == "1" {
		tag = paintTag(paint())
	}
	tag = append(tag, []byte("<script>window.__cfDirect=true;</script>")...)
	body, ok := painted(doc, append(tag, frameTag...))
	if !ok {
		http.Error(w, "Could not prepare HTML.", http.StatusUnprocessableEntity)
		return
	}
	h.Set("Content-Type", mime)
	h.Set(DocumentHeader, id)
	_, _ = w.Write(body)
}
