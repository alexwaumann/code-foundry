package bridge

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHandler(t *testing.T) {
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
		{"another path", http.MethodGet, "/cf/bridge.mjs", "", http.StatusNotFound, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			if tc.ifNoneMatch != "" {
				req.Header.Set("If-None-Match", tc.ifNoneMatch)
			}
			rec := httptest.NewRecorder()
			Handler().ServeHTTP(rec, req)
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
