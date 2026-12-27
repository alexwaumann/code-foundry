// Package bridge serves the script with which an HTML page that the app shows calls Code Foundry:
// `<script src="/cf/v1/bridge.js">` gives the page window.cf. It reads, watches and acts with what
// pluginsdk/pageapi declares, as every page does, runs the commands its thread may run, and follows
// the theme. The page never talks to the API: every call is a postMessage to the GUI, which makes
// it with its own token. The script has no build step and is served as written.
package bridge

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const (
	// Contract is the number of the contract that a page is written for, which is in the address
	// of the script that it loads: what a call takes and gives cannot be told from the call.
	Contract = 1
	// Path is the route of the script, on the pages listener beside /cf/v1/theme.css.
	Path = "/cf/v1/bridge.js"
	// OldPath is the address from before there was a number in it. A page that loads it gets the
	// script of today, which says so to the app, and the app tells the user.
	OldPath = "/cf/bridge.js"
)

// The two files of the script. calls.js is also the app's, for the client of the pages that are
// no frames, so both give the same results.
var (
	//go:embed calls.js
	calls []byte
	//go:embed bridge.js
	client []byte

	script   = slices.Concat(takes(), carries(), calls, client)
	outdated = slices.Concat([]byte("window.__cfOutdated = true;\n"), script)
)

// takes is what calls.js finds in front of it: the actions that take longer than the usual
// seconds, and how long each may take in ms (pageapi.Operation.Takes).
func takes() []byte {
	var each []string
	for _, op := range pageapi.Operations() { // by name: the same script, and ETag, every time
		if t := op.Takes(); t > 0 {
			each = append(each, strconv.Quote(op.Name)+": "+strconv.FormatInt(t.Milliseconds(), 10)) // names are plain ASCII
		}
	}
	return []byte("window.__cfTakes = {" + strings.Join(each, ", ") + "};\n")
}

// carries is what calls.js finds in front of it too: the actions that carry a file's contents,
// and how many bytes of JSON each call of one carries (pageapi.Operation.SentLimit). Any other
// call carries pageapi.SentArgs.
func carries() []byte {
	var each []string
	for _, op := range pageapi.Operations() {
		if s := op.SentLimit(); s > 0 {
			each = append(each, strconv.Quote(op.Name)+": "+strconv.Itoa(s))
		}
	}
	return []byte("window.__cfCarries = {" + strings.Join(each, ", ") + "};\n")
}

// loads is the address of the script for any contract, or the one from before there was a number.
var loads = regexp.MustCompile(`/cf/(?:v(\d+)/)?bridge\.js`)

// Loaded is what a document says of the script that it loads.
type Loaded struct {
	// Loaded: it names an address that the app serves, Path or OldPath.
	Loaded bool
	// Old: of those, it names OldPath alone.
	Old bool
	// Unsupported are the addresses that it names of a contract that this app does not have,
	// such as a newer one's: the page gets no script there, and no window.cf.
	Unsupported []string
}

// Loads is what a document names of the script.
func Loads(document string) Loaded {
	var l Loaded
	current := false
	for _, m := range loads.FindAllStringSubmatch(document, -1) {
		switch m[1] {
		case "":
			l.Loaded = true
		case strconv.Itoa(Contract):
			l.Loaded, current = true, true
		default:
			if !slices.Contains(l.Unsupported, m[0]) {
				l.Unsupported = append(l.Unsupported, m[0])
			}
		}
	}
	l.Old = l.Loaded && !current
	return l
}

// Script returns the source of the script at Path.
func Script() []byte { return bytes.Clone(script) }

// Routes are the script at both addresses, for GET and HEAD, revalidated by its ETag on every
// load. They need no credential (a <script src> sends none) and reveal nothing but the script.
func Routes() map[string]http.Handler {
	return map[string]http.Handler{Path: serve(Path, script), OldPath: serve(OldPath, outdated)}
}

func serve(path string, script []byte) http.Handler {
	sum := sha256.Sum256(script)
	etag := `"` + hex.EncodeToString(sum[:8]) + `"`
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		if r.URL.Path != path {
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			h.Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		h.Set("Content-Type", "text/javascript; charset=utf-8")
		h.Set("Cache-Control", "no-cache")
		h.Set("ETag", etag)
		h.Set("X-Content-Type-Options", "nosniff")
		http.ServeContent(w, r, "bridge.js", time.Time{}, bytes.NewReader(script))
	})
}
