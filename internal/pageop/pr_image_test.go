package pageop

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const (
	attachment = "https://github.com/user-attachments/assets/photo"
	signed     = "https://private-user-images.githubusercontent.com/image?token=secret"
	png        = "\x89PNG\r\n\x1a\n"
)

func TestImagesOfABody(t *testing.T) {
	for body, want := range map[string]bool{
		"![test](" + attachment + ")":                 true,
		"![test][1]\n\n[1]: " + attachment:            true,
		"<img alt='sample' src='" + attachment + "'>": true,
		"Here <img src=\"" + attachment + "\">":       true,
		"[link](" + attachment + ")":                  false,
		"`![test](" + attachment + ")`":               false,
		"```\n<img src='" + attachment + "'>\n```":    false,
		"![another](" + attachment + "2)":             false,
	} {
		if got := markdownShows(body, attachment); got != want {
			t.Errorf("%q: got %v", body, got)
		}
	}
}

// imageGitHub has one pull request, with a reviewer, a comment and a review comment.
type imageGitHub struct {
	codefoundryv1connect.UnimplementedGhServiceHandler
}

func (imageGitHub) GetPullRequestDetail(context.Context, *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error) {
	comment := func(avatar, body string) []*v1.PullRequestComment {
		return []*v1.PullRequestComment{{AuthorAvatarUrl: avatar, Body: body}}
	}
	return connect.NewResponse(&v1.GetPullRequestDetailResponse{Detail: &v1.PullRequestDetail{
		Body:          "![a](" + attachment + "/body)",
		Reviewers:     []*v1.PullRequestReviewer{{AvatarUrl: "https://avatars.githubusercontent.com/u/1"}},
		Comments:      comment("https://avatars.githubusercontent.com/u/2", "![a]("+attachment+"/comment)"),
		ReviewThreads: []*v1.PullRequestReviewThread{{Comments: comment("https://avatars.githubusercontent.com/u/3", "![a]("+attachment+"/review)")}},
	}}), nil
}

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func served(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), ContentLength: -1}
}

// Only what stands in the pull request as an image is fetched.
func TestImagesOfAPullRequest(t *testing.T) {
	var fetched []string
	p := prImage{Deps: Deps{Gh: imageGitHub{}}, transport: transport(func(r *http.Request) (*http.Response, error) {
		fetched = append(fetched, r.URL.String())
		return served(200, png), nil
	})}
	read := func(url string) (pageapi.PullRequestImage, error) {
		a := pageapi.PRImageArgs{PullRequestTarget: pageapi.PullRequestTarget{Repo: "Org/Project", Number: 22}, URL: url}
		if err := p.Normalize(&a); err != nil || a.Repo != "org/project" {
			t.Fatalf("%s: %+v %v", url, a, err)
		}
		return p.Read(t.Context(), a)
	}
	shown := []string{
		attachment + "/body", attachment + "/comment", attachment + "/review",
		"https://avatars.githubusercontent.com/u/1", "https://avatars.githubusercontent.com/u/2", "https://avatars.githubusercontent.com/u/3",
	}
	for _, url := range shown {
		if got, err := read(url); err != nil || got.MIME != "image/png" || string(got.Contents) != png {
			t.Errorf("%s: %+v %v", url, got, err)
		}
	}
	for _, url := range []string{attachment, attachment + "/body2", "https://avatars.githubusercontent.com/u/4"} {
		if _, err := read(url); plugin.ReadErrorCode(err) != pageapi.NotFound {
			t.Errorf("%s: %v", url, err)
		}
	}
	if strings.Join(fetched, " ") != strings.Join(shown, " ") {
		t.Errorf("fetched %q", fetched)
	}
}

func TestFetchImage(t *testing.T) {
	redirect := func(to string) *http.Response {
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": {to}}, Body: http.NoBody}
	}
	for name, tc := range map[string]struct {
		first  *http.Response
		second *http.Response
		code   pageapi.ErrorCode
	}{
		"an attachment":               {redirect(signed), served(200, png), ""},
		"the largest":                 {redirect(signed), served(200, png+strings.Repeat("a", maxImageBytes-len(png))), ""},
		"too large":                   {redirect(signed), served(200, png+strings.Repeat("a", maxImageBytes)), pageapi.TooLarge},
		"too large by its own word":   {redirect(signed), &http.Response{StatusCode: 200, Body: http.NoBody, ContentLength: 1 << 30}, pageapi.TooLarge},
		"a redirect off GitHub":       {redirect("https://example.com/redirect"), nil, pageapi.Failed},
		"a redirect without TLS":      {redirect("http://raw.githubusercontent.com/i"), nil, pageapi.Failed},
		"a redirect that never ends":  {redirect(attachment), nil, pageapi.Failed},
		"a drawing, which has script": {redirect(signed), served(200, "<svg></svg>"), pageapi.Failed},
		"a removed image":             {redirect(signed), served(404, "secret"), pageapi.NotFound},
		"an expired link":             {redirect(signed), served(403, "secret"), pageapi.NotFound},
		"too many requests":           {redirect(signed), served(429, "secret"), pageapi.Unavailable},
		"a broken server":             {redirect(signed), served(502, "secret"), pageapi.Unavailable},
		"offline":                     {nil, nil, pageapi.Unavailable},
		"offline after the redirect":  {redirect(signed), nil, pageapi.Unavailable},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := fetchImage(t.Context(), attachment, transport(func(r *http.Request) (*http.Response, error) {
				for _, key := range []string{"Referer", "Cookie", "Authorization"} {
					if r.Header.Get(key) != "" {
						t.Errorf("sent a %s", key)
					}
				}
				res := map[string]*http.Response{attachment: tc.first, signed: tc.second}[r.URL.String()]
				if res == nil && r.URL.String() != attachment && r.URL.String() != signed {
					t.Errorf("fetched %s", r.URL)
				}
				if res == nil {
					return nil, errors.New("dial tcp: no route to host")
				}
				return res, nil
			}))
			if (err == nil) != (tc.code == "") || (err == nil) != (got.MIME == "image/png") || err != nil && plugin.ReadErrorCode(err) != tc.code {
				t.Fatalf("%q %v, want %q", got.MIME, err, tc.code)
			}
			if err != nil && strings.Contains(err.Error(), "secret") {
				t.Errorf("the page is told %v", err)
			}
		})
	}
	if _, err := fetchImage(t.Context(), "https://example.com/i", nil); plugin.ReadErrorCode(err) != pageapi.Invalid {
		t.Errorf("another host: %v", err)
	}
}

func TestIsGitHubImage(t *testing.T) {
	for source, want := range map[string]bool{
		attachment:                                        true,
		"https://camo.githubusercontent.com/x":            true,
		"https://github.com/o/r/raw/main/x.png":           false,
		"https://github.com/user-attachments/assets/../x": false,
		"https://raw.githubusercontent.com.example.com/i": false,
		"https://raw.githubusercontent.com:8080/i":        false,
		"https://raw.githubusercontent.com/i#part":        false,
	} {
		u, err := url.Parse(source)
		if err != nil {
			t.Fatal(err)
		}
		if got := isGitHubImage(u); got != want {
			t.Errorf("%s: %v", source, got)
		}
	}
}
