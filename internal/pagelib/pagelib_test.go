package pagelib

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// The files a page names by path, and the import map's: all built and served.
func TestServedFiles(t *testing.T) {
	want := []string{JSXPath, TailwindPath, UICSSPath}
	for _, im := range ImportMap {
		want = append(want, im.Path)
	}
	paths := Paths()
	for _, p := range want {
		if !slices.Contains(paths, p) {
			t.Errorf("%s is not served (dist has %v); run make pagelib", p, paths)
		}
	}
	for _, p := range paths {
		if !strings.HasPrefix(p, Prefix) || !(strings.HasSuffix(p, ".js") || strings.HasSuffix(p, ".css") || strings.HasSuffix(p, ".woff2")) {
			t.Errorf("serves %s: want only .js, .css and .woff2 under %s", p, Prefix)
		}
	}
	// The loader's import map names the same files.
	loader := string(files[JSXPath].body)
	for _, im := range ImportMap {
		// Minified: a bare key when it is an identifier, any quotes around the file.
		entry := regexp.MustCompile(`[{,]["']?` + regexp.QuoteMeta(im.Specifier) + "[\"']?:[\"'`]" + regexp.QuoteMeta(strings.TrimPrefix(im.Path, Prefix)) + "[\"'`]")
		if !entry.MatchString(loader) {
			t.Errorf("jsx.js does not map %s to %s", im.Specifier, im.Path)
		}
	}
	// The runtime carries the app's theme; the stylesheet the type roles.
	if tw := string(files[TailwindPath].body); !strings.Contains(tw, "--color-cf-surface") || !strings.Contains(tw, "text/tailwindcss") {
		t.Error("tailwind.js lacks the app's @theme")
	}
	if css := string(files[UICSSPath].body); !strings.Contains(css, ".text-body{") || !strings.Contains(css, ".bg-cf-surface-raised{") {
		t.Error("ui.css lacks the type roles or the cf colours")
	}
	ui := UIExports()
	for _, name := range []string{"Button", "Dialog", "Tabs", "Table", "cn", "toast"} {
		if !slices.Contains(ui, name) {
			t.Errorf("ui-exports.json lacks %s", name)
		}
	}
}

// The addresses from before there was a version serve v1 for good: what a page includes is the same
// file, and a module is the export of the one with the version, so that a page with both has one
// React and one @cf/ui.
func TestOldAddresses(t *testing.T) {
	routes := Routes()
	get := func(path string) (int, string) {
		h := routes[path]
		if h == nil {
			return http.StatusNotFound, ""
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec.Code, rec.Body.String()
	}
	for _, name := range []string{"jsx.js", "tailwind.js", "ui.css", "fonts/jetbrains-mono-regular.woff2"} {
		_, now := get(Prefix + name)
		if code, old := get(OldPrefix + name); code != http.StatusOK || old != now {
			t.Errorf("%s: %d, the same as with the version: %t", name, code, old == now)
		}
	}
	for name, want := range map[string]string{
		"react.js":            "export * from \"./v1/react.js\";\nexport { default } from \"./v1/react.js\";\n",
		"react-dom.js":        "export * from \"./v1/react-dom.js\";\nexport { default } from \"./v1/react-dom.js\";\n",
		"react-dom-client.js": "export * from \"./v1/react-dom-client.js\";\n",
		"jsx-runtime.js":      "export * from \"./v1/jsx-runtime.js\";\n",
		"ui.js":               "export * from \"./v1/ui.js\";\n",
		"icons.js":            "export * from \"./v1/icons.js\";\n",
	} {
		if _, got := get(OldPrefix + name); got != want {
			t.Errorf("%s: %q, want %q", name, got, want)
		}
	}
}

// What v1 is said to mean is what the app is built with. A major version that fails here is a new
// contract: it needs an address of its own (/cf/v2/), beside this one.
func TestContains(t *testing.T) {
	b, err := os.ReadFile("../../gui/frontend/package.json")
	if err != nil {
		t.Fatal(err)
	}
	var pkg struct {
		Dependencies    map[string]string `json:"dependencies"`
		DevDependencies map[string]string `json:"devDependencies"`
	}
	if err := json.Unmarshal(b, &pkg); err != nil {
		t.Fatal(err)
	}
	maps.Copy(pkg.Dependencies, pkg.DevDependencies)
	packages := map[string][]string{"React": {"react", "react-dom"}, "Radix": {"radix-ui"}, "lucide": {"lucide-react"}, "sonner": {"sonner"},
		"Tailwind": {"tailwindcss", "@tailwindcss/browser"}}
	if len(packages) != len(Contains) {
		t.Errorf("Contains has %d libraries, this test %d", len(Contains), len(packages))
	}
	for _, l := range Contains {
		for _, name := range packages[l.Name] {
			if major, _, _ := strings.Cut(pkg.Dependencies[name], "."); major != strconv.Itoa(l.Major) {
				t.Errorf("v1 has %s %d, and the app is built with %s %s", l.Name, l.Major, name, pkg.Dependencies[name])
			}
		}
	}
	if got := ContainsText(); got != "React 19, Radix 1, lucide 1, sonner 2, Tailwind 4" {
		t.Errorf("as text: %q", got)
	}
}

func TestUnversioned(t *testing.T) {
	for text, want := range map[string][]string{
		`<link href="/cf/ui.css"><link href="/cf/theme.css?scheme=dark"><script src="/cf/jsx.js"></script>`: {"/cf/jsx.js", "/cf/theme.css", "/cf/ui.css"},
		`import React from "/cf/react.js"; fetch("/cf/theme.json"); fetch("/cf/theme.json")`:                {"/cf/react.js", "/cf/theme.json"},
		`<link href="/cf/v1/ui.css"><script src="/cf/bridge.js"></script><a href="/cf/notes.html">`:         nil,
	} {
		if got := Unversioned(text); !slices.Equal(got, want) {
			t.Errorf("%s: %v, want %v", text, got, want)
		}
	}
}

func TestHandler(t *testing.T) {
	routes := Routes()
	js := routes[Prefix+"ui.js"]
	css := routes[UICSSPath]
	if js == nil || css == nil {
		t.Fatal("ui.js or ui.css has no route")
	}
	f := files[Prefix+"ui.js"]
	tests := []struct {
		name, method, path, ifNoneMatch string
		h                               http.Handler
		want                            int
		ctype                           string
		body                            bool
	}{
		{"get", http.MethodGet, Prefix + "ui.js", "", js, http.StatusOK, "text/javascript; charset=utf-8", true},
		{"head", http.MethodHead, Prefix + "ui.js", "", js, http.StatusOK, "text/javascript; charset=utf-8", false},
		{"revalidated", http.MethodGet, Prefix + "ui.js", f.etag, js, http.StatusNotModified, "", false},
		{"stale etag", http.MethodGet, Prefix + "ui.js", `"old"`, js, http.StatusOK, "text/javascript; charset=utf-8", true},
		{"stylesheet", http.MethodGet, UICSSPath, "", css, http.StatusOK, "text/css; charset=utf-8", false},
		{"post", http.MethodPost, Prefix + "ui.js", "", js, http.StatusMethodNotAllowed, "", false},
		{"another path", http.MethodGet, Prefix + "ui.mjs", "", js, http.StatusNotFound, "", false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			if tc.ifNoneMatch != "" {
				req.Header.Set("If-None-Match", tc.ifNoneMatch)
			}
			rec := httptest.NewRecorder()
			tc.h.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("status %d, want %d", rec.Code, tc.want)
			}
			if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "*" {
				t.Errorf("ACAO %q, want *", got)
			}
			if tc.want != http.StatusOK && tc.want != http.StatusNotModified {
				return
			}
			if tc.ctype != "" {
				if got := rec.Header().Get("Content-Type"); got != tc.ctype {
					t.Errorf("Content-Type %q, want %q", got, tc.ctype)
				}
			}
			for k, want := range map[string]string{"Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"} {
				if got := rec.Header().Get(k); got != want {
					t.Errorf("%s = %q, want %q", k, got, want)
				}
			}
			if rec.Header().Get("ETag") == "" {
				t.Error("no ETag")
			}
			if tc.body && !bytes.Equal(rec.Body.Bytes(), f.body) {
				t.Error("body is not ui.js")
			}
		})
	}
}
