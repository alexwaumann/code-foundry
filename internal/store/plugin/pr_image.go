package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
	"golang.org/x/net/html"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The page cannot make network requests. A read projects just one raster
// image from a PR it can already read. Restrict BOTH the original URL and
// every redirect, including redirects from GitHub user attachments.
func githubImage(u *url.URL) bool {
	if u == nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || u.Opaque != "" {
		return false
	}
	switch u.Host {
	case "github.com":
		return strings.HasPrefix(u.Path, "/user-attachments/assets/") && !strings.Contains(u.Path, "..") && !strings.Contains(u.Path, "\\")
	case "avatars.githubusercontent.com", "user-images.githubusercontent.com", "private-user-images.githubusercontent.com",
		"raw.githubusercontent.com", "camo.githubusercontent.com", "objects.githubusercontent.com", "github-production-user-asset-6210df.s3.amazonaws.com":
		return true
	}
	return false
}

func htmlImage(raw []byte, want string) bool {
	z := html.NewTokenizer(bytes.NewReader(raw))
	for {
		switch z.Next() {
		case html.ErrorToken:
			return false
		case html.StartTagToken, html.SelfClosingTagToken:
			t := z.Token()
			if t.Data == "img" {
				for _, a := range t.Attr {
					if a.Key == "src" && a.Val == want {
						return true
					}
				}
			}
		}
	}
}

func markdownImage(body, want string) bool {
	if !strings.Contains(body, want) && !strings.Contains(body, "&") {
		return false
	}
	src := []byte(body)
	found := false
	_ = ast.Walk(linkMarkdown.Parser().Parse(text.NewReader(src)), func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if entering {
			switch node := n.(type) {
			case *ast.Image:
				found = string(util.URLEscape(node.Destination, true)) == want
			case *ast.RawHTML:
				found = htmlImage(node.Segments.Value(src), want)
			case *ast.HTMLBlock:
				found = htmlImage(node.Lines().Value(src), want)
			}
		}
		if found {
			return ast.WalkStop, nil
		}
		return ast.WalkContinue, nil
	})
	return found
}

func (d *linkedDetail) containsImage(want string) bool {
	for _, r := range d.Reviewers {
		if r.AvatarURL == want {
			return true
		}
	}
	comments := func(list []linkedComment) bool {
		for _, c := range list {
			if c.AuthorAvatarURL == want || markdownImage(c.Body, want) {
				return true
			}
		}
		return false
	}
	if markdownImage(d.Body, want) || comments(d.Comments) {
		return true
	}
	for _, t := range d.ReviewThreads {
		if comments(t.Comments) {
			return true
		}
	}
	return false
}

var errImage = errors.New("pull request image unavailable")

func (m *Manager) readPRImage(ctx context.Context, q pageapi.PRImageArgs) (json.RawMessage, error) {
	// Avoid a second provider read for every avatar on a subscribed page.
	m.resources.mu.Lock()
	var raw json.RawMessage
	if f := m.resources.active[keyOf(pageapi.PRDetail.Operation, q.PullRequestTarget)]; f != nil && f.latest.Err == nil {
		raw = f.latest.Data
	}
	m.resources.mu.Unlock()
	if raw == nil {
		raw = m.readResource(ctx, ResourceQuery{Name: "pr.detail", Repo: q.Repo, Number: q.Number}).Data
	}
	var res struct{ Detail linkedDetail }
	if json.Unmarshal(raw, &res) != nil || !strings.EqualFold(res.Detail.PullRequest.RepoSlug, q.Repo) ||
		res.Detail.PullRequest.Number != q.Number || !res.Detail.containsImage(q.URL) {
		return nil, errImage
	}
	return fetchPRImage(ctx, q.URL, nil)
}

// No token, cookie jar, referrer, or page-supplied headers. Never forward
// response headers, signed URLs, or errors containing them to the page.
func fetchPRImage(ctx context.Context, source string, transport http.RoundTripper) (json.RawMessage, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
	if err != nil || !githubImage(req.URL) {
		return nil, errImage
	}
	client := http.Client{Transport: transport, CheckRedirect: func(next *http.Request, via []*http.Request) error {
		if len(via) > 4 || !githubImage(next.URL) {
			return errImage
		}
		next.Header.Del("Referer")
		return nil
	}}
	resp, err := client.Do(req)
	if err != nil {
		return nil, errImage
	}
	defer resp.Body.Close()
	// Leave room for base64 and the envelope in a 2 MiB resource.
	const limit = (3 << 19) - 1024
	if resp.StatusCode != http.StatusOK || resp.ContentLength > limit {
		return nil, errImage
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(data) > limit {
		return nil, errImage
	}
	mime := http.DetectContentType(data)
	switch mime {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return json.Marshal(struct {
			MIME     string `json:"mime"`
			Contents []byte `json:"contents"`
		}{mime, data})
	}
	return nil, errImage
}
