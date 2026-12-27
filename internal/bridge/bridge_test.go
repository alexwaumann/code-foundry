package bridge

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The page's clock gives each long action the time that the daemon gives it: the script starts
// with them, in milliseconds, before calls.js reads them.
func TestScriptCarriesWhatActionsTake(t *testing.T) {
	head, _, ok := strings.Cut(string(Script()), ";\n")
	object, found := strings.CutPrefix(head, "window.__cfTakes = ")
	if !ok || !found {
		t.Fatalf("the script starts %.80q, want window.__cfTakes", head)
	}
	var got map[string]int64
	if err := json.Unmarshal([]byte(object), &got); err != nil {
		t.Fatalf("window.__cfTakes: %v", err)
	}
	want := map[string]int64{}
	for _, op := range pageapi.Operations() {
		if t := op.Takes(); t > 0 {
			want[op.Name] = t.Milliseconds()
		}
	}
	if len(want) == 0 || !reflect.DeepEqual(got, want) {
		t.Errorf("window.__cfTakes = %v, want %v", got, want)
	}
}

// A page's client lets the actions that carry a file's contents carry what the daemon takes of
// them: the script names each, after what they take.
func TestScriptCarriesWhatFilesTake(t *testing.T) {
	_, rest, _ := strings.Cut(string(Script()), ";\n")
	head, _, ok := strings.Cut(rest, ";\n")
	object, found := strings.CutPrefix(head, "window.__cfCarries = ")
	if !ok || !found {
		t.Fatalf("the script goes on %.80q, want window.__cfCarries", head)
	}
	var got map[string]int
	if err := json.Unmarshal([]byte(object), &got); err != nil {
		t.Fatalf("window.__cfCarries: %v", err)
	}
	want := map[string]int{"file.edit": pageapi.CarriedArgs, "file.write": pageapi.CarriedArgs}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("window.__cfCarries = %v, want %v", got, want)
	}
}

func TestLoads(t *testing.T) {
	for document, want := range map[string]Loaded{
		`<script src="/cf/v1/bridge.js"></script>`:                                    {Loaded: true},
		`<script src="/cf/bridge.js"></script>`:                                       {Loaded: true, Old: true},
		`<script src="/cf/v1/bridge.js"></script><p>was /cf/bridge.js`:                {Loaded: true},
		`<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/jsx.js">`: {},
		// A newer contract's address, or one there never was, is no script of this app.
		`<script src="/cf/v2/bridge.js"></script>`:                                {Unsupported: []string{"/cf/v2/bridge.js"}},
		`<script src="/cf/v0/bridge.js"></script><script src="/cf/v0/bridge.js">`: {Unsupported: []string{"/cf/v0/bridge.js"}},
		`<script src="/cf/v2/bridge.js"></script><script src="/cf/v1/bridge.js">`: {Loaded: true, Unsupported: []string{"/cf/v2/bridge.js"}},
	} {
		if got := Loads(document); !reflect.DeepEqual(got, want) {
			t.Errorf("Loads(%s) = %+v", document, got)
		}
	}
}

func TestRoutes(t *testing.T) {
	handler := Routes()[Path]
	first := httptest.NewRecorder()
	handler.ServeHTTP(first, httptest.NewRequest(http.MethodGet, Path, nil))
	etag := first.Header().Get("ETag")
	tests := []struct {
		name, method, path, ifNoneMatch string
		want                            int
		body                            bool
	}{
		{"get", http.MethodGet, Path, "", http.StatusOK, true},
		{"head", http.MethodHead, Path, "", http.StatusOK, false},
		{"revalidated", http.MethodGet, Path, etag, http.StatusNotModified, false},
		{"stale etag", http.MethodGet, Path, `"old"`, http.StatusOK, true},
		{"post", http.MethodPost, Path, "", http.StatusMethodNotAllowed, false},
		{"another path", http.MethodGet, "/cf/v1/bridge.mjs", "", http.StatusNotFound, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			if tc.ifNoneMatch != "" {
				req.Header.Set("If-None-Match", tc.ifNoneMatch)
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("status %d, want %d", rec.Code, tc.want)
			}
			if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "*" {
				t.Errorf("ACAO %q, want *", got)
			}
			if tc.want != http.StatusOK && tc.want != http.StatusNotModified {
				return
			}
			for k, want := range map[string]string{
				"Content-Type":           "text/javascript; charset=utf-8",
				"Cache-Control":          "no-cache",
				"ETag":                   etag,
				"X-Content-Type-Options": "nosniff",
			} {
				if tc.want == http.StatusNotModified && k == "Content-Type" {
					continue
				}
				if got := rec.Header().Get(k); got != want {
					t.Errorf("%s = %q, want %q", k, got, want)
				}
			}
			if got := bytes.Equal(rec.Body.Bytes(), script); got != tc.body {
				t.Errorf("body is the script: %v, want %v", got, tc.body)
			}
		})
	}
}

// The address from before gives the same script, which then says that the page is of an earlier
// contract.
func TestOldAddress(t *testing.T) {
	got := httptest.NewRecorder()
	Routes()[OldPath].ServeHTTP(got, httptest.NewRequest(http.MethodGet, OldPath, nil))
	first, rest, _ := bytes.Cut(got.Body.Bytes(), []byte("\n"))
	if got.Code != http.StatusOK || string(first) != "window.__cfOutdated = true;" || !bytes.Equal(rest, Script()) {
		t.Fatalf("status %d, first line %q", got.Code, first)
	}
}
