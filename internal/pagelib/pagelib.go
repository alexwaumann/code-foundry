// Package pagelib serves the page library (docs/notes/page-library.md): what a page the
// model shows loads from /cf/v1/ to be a React app built from the app's own components, with
// no build step. React as ES modules, @cf/ui (every components/ui component and cn) with
// its stylesheet, @cf/icons (lucide-react's icons), the TSX loader /cf/v1/jsx.js that installs
// the import map, and the Tailwind browser runtime with the app's theme.
//
// Pages are files that live for years, so the addresses have a version (Contains says what v1
// is), and the ones from before there was a number serve v1 for good (Routes).
//
// dist/ is built from the GUI's sources by gui/frontend/vite.pagelib.config.ts (`make
// pagelib`, which `make gen` runs) and committed like generated code; `make check`
// rebuilds it and fails on a diff. The daemon serves it as embedded, nothing derived here.
package pagelib

import (
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Prefix is where the files are served, on the pages listener beside /cf/v1/theme.css and
// /cf/v1/bridge.js. OldPrefix is where they were before there was a version in the address.
const (
	Prefix    = "/cf/v1/"
	OldPrefix = "/cf/"
)

// Contains is what v1 means: the major version of each library that a page gets under Prefix. A
// new major of any of them can break a page that is already written, so it gets a new prefix, and
// this one stays. A test holds it to the versions that the app is built with.
var Contains = []Library{{"React", 19}, {"Radix", 1}, {"lucide", 1}, {"sonner", 2}, {"Tailwind", 4}}

// Library is one of them.
type Library struct {
	Name  string
	Major int
}

// ContainsText is Contains as a sentence has it: "React 19, Radix 1, …".
func ContainsText() string {
	names := make([]string, len(Contains))
	for i, l := range Contains {
		names[i] = l.Name + " " + strconv.Itoa(l.Major)
	}
	return strings.Join(names, ", ")
}

// Unversioned are the addresses without a version that a document names, of the files that a page
// includes or imports by path, sorted. The bridge's is told apart (bridge.Loads), since a page
// that names it may also expect other results.
func Unversioned(document string) []string {
	var out []string
	for _, m := range unversioned.FindAllString(document, -1) {
		if !slices.Contains(out, m) {
			out = append(out, m)
		}
	}
	slices.Sort(out)
	return out
}

var unversioned = regexp.MustCompile(`/cf/(?:(?:jsx|tailwind|ui|icons|react|react-dom|react-dom-client|jsx-runtime)\.js|(?:ui|theme)\.css|theme\.json)\b`)

// Names says whether a document names a file of the page library or the theme by its address,
// path being the one with the version: that one or the one from before it.
func Names(document, path string) bool {
	return strings.Contains(document, path) || strings.Contains(document, OldPrefix+strings.TrimPrefix(path, Prefix))
}

// Import is one specifier of the import map /cf/v1/jsx.js installs and the file it names.
type Import struct {
	Specifier string `json:"specifier"`
	Path      string `json:"path"`
	What      string `json:"what"`
}

// ImportMap is the import map /cf/v1/jsx.js installs (src/pagelib/jsx.ts IMPORTS; the test
// checks the built loader names every path).
var ImportMap = []Import{
	{"react", Prefix + "react.js", "React 19, the app's"},
	{"react-dom", Prefix + "react-dom.js", "createPortal, flushSync"},
	{"react-dom/client", Prefix + "react-dom-client.js", "createRoot"},
	{"react/jsx-runtime", Prefix + "jsx-runtime.js", "what the loader's JSX compiles to"},
	{"@cf/ui", Prefix + "ui.js", "every components/ui component, cn and toast"},
	{"@cf/icons", Prefix + "icons.js", "every lucide icon by its plain name"},
}

// The scripts and the stylesheet a page includes by path.
const (
	JSXPath      = Prefix + "jsx.js"
	TailwindPath = Prefix + "tailwind.js"
	UICSSPath    = Prefix + "ui.css"
)

//go:embed dist
var dist embed.FS

// file is one served file: its bytes, type and ETag.
type file struct {
	body  []byte
	ctype string
	etag  string
}

// contentTypes are the served extensions; anything else in dist (ui-exports.json) is not
// served.
var contentTypes = map[string]string{
	".js":  "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	// The app's code font, which ui.css names.
	".woff2": "font/woff2",
}

// files is every served file by its URL path, read once from the embedded dist.
var files = func() map[string]file {
	out := map[string]file{}
	_ = fs.WalkDir(dist, "dist", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		ctype, ok := contentTypes[path.Ext(p)]
		if !ok {
			return nil
		}
		body, err := dist.ReadFile(p)
		if err != nil {
			return err
		}
		out[Prefix+strings.TrimPrefix(p, "dist/")] = newFile(body, ctype)
		return nil
	})
	return out
}()

// aliases is what the addresses without a version serve, by path: v1, whatever comes after it. A
// module there is one line that exports the module at its address with the version, not the same
// text again, which a browser would run as a second React beside the first. The chunks are only
// named by the modules, so they have no old address.
var aliases = func() map[string]file {
	out := map[string]file{}
	for p, f := range files {
		name := strings.TrimPrefix(p, Prefix)
		switch {
		case strings.HasPrefix(name, "chunks/"):
			continue
		case path.Ext(name) == ".js" && p != JSXPath && p != TailwindPath:
			body := "export * from \"./v1/" + name + "\";\n"
			if defaultExport.Match(f.body) {
				body += "export { default } from \"./v1/" + name + "\";\n"
			}
			f = newFile([]byte(body), f.ctype)
		}
		out[OldPrefix+name] = f
	}
	return out
}()

// defaultExport is a default export as the build writes it.
var defaultExport = regexp.MustCompile(`\bas default\b`)

func newFile(body []byte, ctype string) file {
	sum := sha256.Sum256(body)
	return file{body: body, ctype: ctype, etag: `"` + hex.EncodeToString(sum[:8]) + `"`}
}

// Paths returns every path served under Prefix, sorted.
func Paths() []string {
	out := make([]string, 0, len(files))
	for p := range files {
		out = append(out, p)
	}
	slices.Sort(out)
	return out
}

// UIExports returns @cf/ui's export names, sorted (dist/ui-exports.json, written by the
// build from ui.js itself).
func UIExports() []string {
	raw, err := dist.ReadFile("dist/ui-exports.json")
	if err != nil {
		return nil
	}
	var names []string
	if json.Unmarshal(raw, &names) != nil {
		return nil
	}
	return names
}

// Routes returns a handler per served path, those without a version included, for the pages
// listener's route map (the most specific route wins, so these sit beside the theme's /cf/ prefix).
func Routes() map[string]http.Handler {
	out := make(map[string]http.Handler, len(files)+len(aliases))
	for _, served := range []map[string]file{files, aliases} {
		for p, f := range served {
			out[p] = handler(p, f)
		}
	}
	return out
}

// handler serves GET (and HEAD) of one file: revalidated by its ETag on every load, so an
// update reaches the next page load and an unchanged file is a 304. Any origin, no
// credential: like the bridge script, it reveals nothing but itself.
func handler(p string, f file) http.Handler {
	name := path.Base(p)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		if r.URL.Path != p {
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			h.Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		h.Set("Content-Type", f.ctype)
		h.Set("Cache-Control", "no-cache")
		h.Set("ETag", f.etag)
		h.Set("X-Content-Type-Options", "nosniff")
		http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(f.body))
	})
}
