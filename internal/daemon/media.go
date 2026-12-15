package daemon

import (
	"net/http"

	"github.com/alexwaumann/code-foundry/internal/preview"
)

// withMedia serves the media route (preview.MediaHandler, docs/notes/file-previews-2-daemon.md)
// on the API listener ahead of next, outside CORS and the bearer check: a <video src> sends
// no header, so the grant in its URL is the credential. Pages never reach it as their own
// origin, and get no CORS headers from it. The addresses a page asks for itself
// (preview.PageLinks) are beside it, with headers of their own.
func withMedia(media, pageLinks, next http.Handler) http.Handler {
	m := http.NewServeMux()
	m.Handle(preview.MediaPrefix, media)
	m.Handle(preview.PageFilesPrefix, pageLinks)
	m.Handle("/", next)
	return m
}
