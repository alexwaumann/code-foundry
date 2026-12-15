package pageop

import (
	"context"
	"net/url"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.InWindow(pageapi.PRLinkOpen, prLinkOpen{d}) })
}

// prLinkOpen opens a link that the pull request has: in a text, of a check or of a commit. The
// user is asked about one that leads off GitHub, since anybody can write one there.
type prLinkOpen struct{ Deps }

func (prLinkOpen) Normalize(a *pageapi.PRLinkOpenArgs) error {
	if _, err := webAddress(a.URL); err != nil {
		return err
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func (p prLinkOpen) Ask(ctx context.Context, a *pageapi.PRLinkOpenArgs) (*plugin.Question, error) {
	to, err := p.find(ctx, *a)
	if err != nil || to.Scheme == "https" && to.Host == "github.com" {
		return nil, err
	}
	return &plugin.Question{
		Title: "Open " + to.Host + " in your browser?", Message: to.String(), Label: "Open link", Tone: plugin.ToneNeutral,
	}, nil
}

// Find looks again once the user has agreed: the link may be gone by then.
func (p prLinkOpen) Find(ctx context.Context, a pageapi.PRLinkOpenArgs) (plugin.Handover, error) {
	to, err := p.find(ctx, a)
	if err != nil {
		return plugin.Handover{}, err
	}
	return plugin.Handover{OpenURL: to.String()}, nil
}

func (p prLinkOpen) find(ctx context.Context, a pageapi.PRLinkOpenArgs) (*url.URL, error) {
	d, err := p.currentDetail(ctx, a.PullRequestTarget)
	if err != nil {
		return nil, err
	}
	if !detailContains(d, a.URL) {
		return nil, pageapi.Errorf(pageapi.NotFound, "link unavailable, refresh the pull request")
	}
	return webAddress(a.URL)
}

// currentDetail is the pull request from the GitHub store, if it is the one asked for.
func (d Deps) currentDetail(ctx context.Context, t pageapi.PullRequestTarget) (*v1.PullRequestDetail, error) {
	res, err := d.pullRequest(ctx, t)
	if err != nil {
		return nil, err
	}
	pr := res.GetDetail().GetPullRequest()
	if !strings.EqualFold(pr.GetRepoSlug(), t.Repo) || pr.GetNumber() != t.Number {
		return nil, pageapi.Errorf(pageapi.Unavailable, "pull request unavailable")
	}
	return res.GetDetail(), nil
}

func detailContains(d *v1.PullRequestDetail, link string) bool {
	for _, c := range d.GetChecks() {
		if c.GetUrl() == link {
			return true
		}
	}
	for _, c := range d.GetCommits() {
		if gh.IsCommitSHA(c.GetSha()) && link == "https://github.com/"+d.GetPullRequest().GetRepoSlug()+"/commit/"+c.GetSha() {
			return true
		}
	}
	if markdownContains(d.GetBody(), link) || commentsContain(d.GetComments(), link) {
		return true
	}
	for _, t := range d.GetReviewThreads() {
		if commentsContain(t.GetComments(), link) {
			return true
		}
	}
	return false
}

func commentsContain(comments []*v1.PullRequestComment, link string) bool {
	for _, c := range comments {
		if c.GetUrl() == link || markdownContains(c.GetBody(), link) {
			return true
		}
	}
	return false
}

var linkMarkdown = goldmark.New(goldmark.WithExtensions(extension.GFM, extension.Footnote))

// Match rendered GFM links, including references and bare URLs. Code,
// images and unrendered HTML are not a source of browser destinations.
func markdownContains(body, link string) bool {
	if body == "" {
		return false
	}
	source := []byte(body)
	found := false
	_ = ast.Walk(linkMarkdown.Parser().Parse(text.NewReader(source)), func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		var dest string
		switch node := n.(type) {
		case *ast.Image:
			return ast.WalkSkipChildren, nil
		case *ast.Link:
			dest = string(util.URLEscape(node.Destination, true))
		case *ast.AutoLink:
			dest = string(node.URL(source))
		default:
			return ast.WalkContinue, nil
		}
		if dest == "" || strings.HasPrefix(dest, "#") {
			return ast.WalkContinue, nil
		}
		u, err := url.Parse(dest)
		if err != nil {
			return ast.WalkContinue, nil
		}
		if !u.IsAbs() {
			base := url.URL{Scheme: "https", Host: "github.com", Path: "/"}
			dest = base.ResolveReference(u).String()
		}
		if dest == link {
			found = true
			return ast.WalkStop, nil
		}
		return ast.WalkContinue, nil
	})
	return found
}
