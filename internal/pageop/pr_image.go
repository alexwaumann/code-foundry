package pageop

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
	"golang.org/x/net/html"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.PRImage, prImage{Deps: d}) })
}

// prImage is one raster image that a pull request shows: in its description, a comment or an
// avatar. A page has no network of its own, and this must not become one, so the URL has to
// be one GitHub serves images from, and one that stands in this pull request. Redirects are
// held to the first rule too, since GitHub's attachments redirect.
type prImage struct {
	Deps
	transport http.RoundTripper // nil: the default one
}

// maxImageBytes leaves room for base64 and the rest of the result under the host's limit.
const maxImageBytes = 3<<19 - 1024

func (prImage) Normalize(a *pageapi.PRImageArgs) error {
	if u, err := url.Parse(a.URL); err != nil || !isGitHubImage(u) || len(a.URL) > 4096 {
		return errors.New("expected a GitHub image URL")
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func (p prImage) Read(ctx context.Context, a pageapi.PRImageArgs) (pageapi.PullRequestImage, error) {
	res, err := p.pullRequest(ctx, a.PullRequestTarget)
	if err != nil {
		return pageapi.PullRequestImage{}, err
	}
	if !showsImage(res.GetDetail(), a.URL) {
		return pageapi.PullRequestImage{}, pageapi.Errorf(pageapi.NotFound, "the pull request does not show this image")
	}
	return fetchImage(ctx, a.URL, p.transport)
}

func isGitHubImage(u *url.URL) bool {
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

func showsImage(d *v1.PullRequestDetail, want string) bool {
	for _, r := range d.GetReviewers() {
		if r.GetAvatarUrl() == want {
			return true
		}
	}
	inComments := func(list []*v1.PullRequestComment) bool {
		for _, c := range list {
			if c.GetAuthorAvatarUrl() == want || markdownShows(c.GetBody(), want) {
				return true
			}
		}
		return false
	}
	if markdownShows(d.GetBody(), want) || inComments(d.GetComments()) {
		return true
	}
	for _, t := range d.GetReviewThreads() {
		if inComments(t.GetComments()) {
			return true
		}
	}
	return false
}

var imageMarkdown = goldmark.New(goldmark.WithExtensions(extension.GFM, extension.Footnote))

// markdownShows reports whether body, rendered, has the image: one in code or a link to it
// does not count.
func markdownShows(body, want string) bool {
	if !strings.Contains(body, want) && !strings.Contains(body, "&") {
		return false
	}
	src := []byte(body)
	found := false
	_ = ast.Walk(imageMarkdown.Parser().Parse(text.NewReader(src)), func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if entering {
			switch node := n.(type) {
			case *ast.Image:
				found = string(util.URLEscape(node.Destination, true)) == want
			case *ast.RawHTML:
				found = htmlShows(node.Segments.Value(src), want)
			case *ast.HTMLBlock:
				found = htmlShows(node.Lines().Value(src), want)
			}
		}
		if found {
			return ast.WalkStop, nil
		}
		return ast.WalkContinue, nil
	})
	return found
}

func htmlShows(raw []byte, want string) bool {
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

var errRedirect = errors.New("not a GitHub image")

// fetchImage sends no token, cookie or referrer. What it says when it fails never has a
// response's header, a signed URL or an error with one in it.
func fetchImage(ctx context.Context, source string, transport http.RoundTripper) (pageapi.PullRequestImage, error) {
	failed := func(code pageapi.ErrorCode, why string) (pageapi.PullRequestImage, error) {
		return pageapi.PullRequestImage{}, pageapi.Errorf(code, "%s", why)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
	if err != nil || !isGitHubImage(req.URL) {
		return failed(pageapi.Invalid, "expected a GitHub image URL")
	}
	client := http.Client{Transport: transport, CheckRedirect: func(next *http.Request, via []*http.Request) error {
		if len(via) > 4 || !isGitHubImage(next.URL) {
			return errRedirect
		}
		next.Header.Del("Referer")
		return nil
	}}
	resp, err := client.Do(req)
	switch {
	case errors.Is(err, errRedirect):
		return failed(pageapi.Failed, "the image is not on GitHub")
	case err != nil:
		return failed(pageapi.Unavailable, "cannot reach the image")
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusOK:
	case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500:
		return failed(pageapi.Unavailable, "GitHub does not serve the image now")
	default:
		return failed(pageapi.NotFound, "GitHub has no such image")
	}
	if resp.ContentLength > maxImageBytes {
		return failed(pageapi.TooLarge, "the image is over 1.5 MiB")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxImageBytes+1))
	if err != nil {
		return failed(pageapi.Unavailable, "cannot reach the image")
	}
	if len(data) > maxImageBytes {
		return failed(pageapi.TooLarge, "the image is over 1.5 MiB")
	}
	switch mime := http.DetectContentType(data); mime {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return pageapi.PullRequestImage{MIME: mime, Contents: data}, nil
	}
	return failed(pageapi.Failed, "not a PNG, JPEG, GIF or WebP image")
}
