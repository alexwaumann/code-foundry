package plugin

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const sampleImage = "https://github.com/user-attachments/assets/photo"

func TestPRImageSources(t *testing.T) {
	for _, tc := range []struct {
		body string
		want bool
	}{
		{"![test](" + sampleImage + ")", true},
		{"![test][1]\n\n[1]: " + sampleImage, true},
		{"<img alt='sample' src='" + sampleImage + "'>", true},
		{"Here <img src=\"" + sampleImage + "\">", true},
		{"[link](" + sampleImage + ")", false},
		{"`![test](" + sampleImage + ")`", false},
		{"```\n<img src='" + sampleImage + "'>\n```", false},
		{"![another](" + sampleImage + "2)", false},
	} {
		if got := markdownImage(tc.body, sampleImage); got != tc.want {
			t.Errorf("source %q: got %v", tc.body, got)
		}
	}
	var detail linkedDetail
	if err := json.Unmarshal([]byte(`{"reviewers":[{"avatarUrl":"reviewer"}],"comments":[{"authorAvatarUrl":"author"}],"reviewThreads":[{"comments":[{"body":"![test](https://github.com/user-attachments/assets/photo)"}]}]}`), &detail); err != nil {
		t.Fatal(err)
	}
	if !detail.containsImage("reviewer") || !detail.containsImage("author") || !detail.containsImage(sampleImage) || detail.containsImage("other") {
		t.Fatal("expected only the referenced images")
	}
	providers, err := byName(operations(pageapi.Operations()), legacyProviders(&Manager{}))
	if err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{sampleImage, "https://github.com/other", "https://example.com/img", "file:///tmp/test", "https://user@avatars.githubusercontent.com/user", "http://raw.githubusercontent.com/i"} {
		raw, _ := json.Marshal(map[string]any{"repo": "Org/Project", "number": 22, "url": source})
		r, err := providers["pr.image"].open(pageCall{args: string(raw)})
		if (err == nil) != (source == sampleImage) || err == nil && !strings.Contains(r.key.args, `"repo":"org/project"`) {
			t.Fatalf("image %s: %v", source, err)
		}
	}
}

type imageTransport func(*http.Request) *http.Response

func (f imageTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r), nil }

func TestPRImageTransport(t *testing.T) {
	const target = "https://private-user-images.githubusercontent.com/image"
	for _, tc := range []struct {
		redirect, body string
		ok             bool
	}{
		{target, "\x89PNG\r\n\x1a\n", true},
		{"https://example.com/redirect", "\x89PNG\r\n\x1a\n", false},
		{target, "<svg></svg>", false},
		{target, "GIF89a" + strings.Repeat("a", 2<<20), false},
	} {
		raw, err := fetchPRImage(context.Background(), sampleImage, imageTransport(func(r *http.Request) *http.Response {
			for _, key := range []string{"Referer", "Cookie", "Authorization"} {
				if r.Header.Get(key) != "" {
					t.Fatal("unexpected header", key)
				}
			}
			switch r.URL.String() {
			case sampleImage:
				return &http.Response{StatusCode: 302, Header: http.Header{"Location": {tc.redirect}}, Body: http.NoBody}
			case target:
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(tc.body))}
			default:
				t.Fatal("unexpected fetch", r.URL)
				return nil
			}
		}))
		if (err == nil) != tc.ok || tc.ok && !strings.Contains(string(raw), "image/png") {
			t.Fatalf("unexpected response: %v", err)
		}
	}
}
