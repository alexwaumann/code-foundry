package preview

import (
	_ "embed"
	"net/http"
	"slices"
)

// A page shown in the app's frame cannot open a window, show a dialog or save a file
// (the GUI's host has none of those for a frame), and a link that left the frame would
// show a site with none of the browser's sign-ins and no way back. frame.js makes up for
// that in the page itself (docs/notes/page-frame-links.md): the daemon writes it, inline,
// into the head of every HTML document a frame navigates to, after the paint tag when
// there is one. A document the page reads with fetch() is served as written.
//
// find.js is the search of the app's find bar (docs/notes/page-find.md), which frame.js takes over
// from the window. The app puts the same one into a plugin's page and a self-contained one.

//go:embed find.js
var findJS []byte

//go:embed frame.js
var frameJS []byte

var frameTag = slices.Concat([]byte("<script>"), findJS, frameJS, []byte("</script>"))

// navigated reports whether r loads a document into a frame or a window, by its
// Sec-Fetch-Dest (fetch() and XMLHttpRequest send "empty"). A client that sends none (a
// WebKit before 16.4) is taken to only for a thread's page, which the frame asks for with
// ThemedParam.
func navigated(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Dest") {
	case "document", "iframe", "frame":
		return true
	case "":
		return r.URL.Query().Get(ThemedParam) == "1"
	}
	return false
}
