package proxyfetch

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestServiceOrigin(t *testing.T) {
	for _, origin := range []string{"https://internal", "https://api.company.test", "https://tracker:8443"} {
		if !ValidOrigin(origin) || !ValidTarget(origin, origin+"/v1/issues?state=open") {
			t.Errorf("rejected %q", origin)
		}
	}
	for _, origin := range []string{"", "http://tracker", "https://", "https://me@tracker", "https://tracker.", "https://.com", "https://a..b", "https://a:b", "https://a:00080", "https://a:443", "https://a:65536", "https://a:0", "https://Example.com", "https://аpi.test", "https://a/", "https://a#f", "https://a?b", "https://a%2eb", "https://-a", "https://a\n"} {
		if ValidOrigin(origin) {
			t.Errorf("accepted %q", origin)
		}
	}
	for _, target := range []string{"http://api.test", "https://api.test.example", "https://api.test:443", "https://api.test@other.test/", "https://other@api.test", "https://api.test\\example", "https://api.test//other", "https://api.test/%2fother", "https://api.test/path#", "https://api.test/a b", "https://api.test/" + strings.Repeat("x", 8192)} {
		if ValidTarget("https://api.test", target) {
			t.Errorf("accepted %q", target)
		}
	}
	for _, token := range []string{"", "user:pass", "Bearer token", "abc\r\nHeader", "a=b", "=", strings.Repeat("a", 1801)} {
		if ValidBearer(token) {
			t.Error("invalid token accepted")
		}
	}
}

func TestBearerJSON(t *testing.T) {
	const token = "only-test.token+="
	var calls atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer "+token || r.Header.Get("Cookie") != "" || r.Header.Get("Accept") != "application/json" || r.Method != "GET" {
			t.Error("unexpected request")
		}
		w.Header().Set("Content-Type", "application/problem+json; charset=utf-8")
		w.Header().Set("X-Private", token)
		w.Header().Set("X-Account", "ada")
		w.Header().Set("ETag", `"1"`)
		w.Header().Set("X-RateLimit-Remaining", "9")
		w.Header().Set("Retry-After", token)
		w.Header().Add("Link", `</ok?page=2&t=`+url.QueryEscape(token)+`>; rel="next"`)
		w.Header().Set("Set-Cookie", "hidden=yes")
		switch r.URL.Path {
		case "/redirect":
			http.Redirect(w, r, "/next", http.StatusTemporaryRedirect)
		case "/empty":
			w.WriteHeader(http.StatusNoContent)
		case "/denied":
			w.WriteHeader(http.StatusForbidden)
			_, _ = io.WriteString(w, `{"reason":"expired"}`)
		case "/echo":
			_, _ = fmt.Fprintf(w, `{"echo":%q}`, r.Header.Get("Authorization"))
		case "/escaped":
			_, _ = io.WriteString(w, `{"echo":"only-test.\u0074oken+=","echo":1}`)
		case "/invalid":
			_, _ = io.WriteString(w, "{}{}")
		case "/large":
			_, _ = io.WriteString(w, strings.Repeat(" ", MaxServiceBody)+"[]")
		case "/text":
			w.Header().Set("Content-Type", "text/plain")
			_, _ = io.WriteString(w, "{}")
		default:
			_, _ = io.WriteString(w, `{"read":true}`)
		}
	}))
	defer srv.Close()
	c := New(Options{Allow: []netip.AddrPort{netip.MustParseAddrPort(srv.Listener.Addr().String())}})
	defer c.Close()
	c.http.Transport.(*http.Transport).TLSClientConfig = srv.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	load := func(context.Context) (string, error) { return token, nil }
	for _, tc := range []struct {
		path   string
		status int
		body   string
	}{
		{"/ok?x=1", 200, `{"read":true}`}, {"/empty", 204, ""}, {"/denied", 403, `{"reason":"expired"}`},
		{"/redirect", 0, ""}, {"/echo", 0, ""}, {"/escaped", 0, ""}, {"/large", 0, ""}, {"/text", 0, ""}, {"/invalid", 0, ""},
	} {
		before := calls.Load()
		got, err := c.BearerJSON(t.Context(), "plugin:example", srv.URL, srv.URL+tc.path, load)
		if calls.Load() != before+1 || got.Status != tc.status || got.Body != tc.body || (err == nil) != (tc.status != 0) || err != nil && strings.Contains(err.Error(), token) {
			t.Errorf("%s: status %d, %d bytes, %v", tc.path, got.Status, len(got.Body), err)
		}
		if tc.status == 0 {
			continue
		}
		// Nothing of the account, no cookie, and no value that has the token.
		delete(got.Header, "date")
		if want := map[string]string{"content-type": "application/problem+json; charset=utf-8", "etag": `"1"`, "x-ratelimit-remaining": "9"}; !maps.Equal(got.Header, want) || got.Text != http.StatusText(tc.status) {
			t.Errorf("%s: %q, headers %v", tc.path, got.Text, got.Header)
		}
	}
	before := calls.Load()
	_, err := c.BearerJSON(t.Context(), "a", srv.URL, "https://other.test/", func(context.Context) (string, error) { t.Error("read token for other origin"); return "", nil })
	if err == nil {
		t.Fatal("changed service accepted")
	}
	_, err = c.BearerJSON(t.Context(), "a", srv.URL, srv.URL, func(context.Context) (string, error) { return token, errors.New(token) })
	if err == nil || strings.Contains(err.Error(), token) || calls.Load() != before {
		t.Fatal("Keychain failure not contained")
	}
	blocked := New(Options{})
	defer blocked.Close()
	if _, err := blocked.BearerJSON(t.Context(), "b", srv.URL, srv.URL, load); err == nil || calls.Load() != before {
		t.Fatal("loopback request allowed")
	}
}

func TestServiceCancellation(t *testing.T) {
	entered, stopped := make(chan struct{}), make(chan struct{})
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-r.Context().Done()
		close(stopped)
	}))
	defer srv.Close()
	c := New(Options{Allow: []netip.AddrPort{netip.MustParseAddrPort(srv.Listener.Addr().String())}})
	defer c.Close()
	c.http.Transport.(*http.Transport).TLSClientConfig = srv.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := c.BearerJSON(ctx, "a", srv.URL, srv.URL, func(context.Context) (string, error) { return "synthetic", nil })
		done <- err
	}()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("request did not arrive")
	}
	cancel()
	if err := <-done; err == nil {
		t.Fatal("request was not cancelled")
	}
	select {
	case <-stopped:
	case <-time.After(3 * time.Second):
		t.Fatal("server did not observe cancellation")
	}
}
