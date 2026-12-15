package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"unicode"

	"connectrpc.com/connect"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// GitHub is the part of the app's GitHub service that the host itself reads, to check where
// a page wants to go: a page can name a candidate, but cannot turn a gesture into an
// arbitrary external launch or clipboard write. The daemon passes the service its windows
// use.
type GitHub interface {
	GetPullRequestDetail(context.Context, *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error)
	GetDashboard(context.Context, *connect.Request[v1.GetDashboardRequest]) (*connect.Response[v1.GetDashboardResponse], error)
}

// askGitHub is one read of it, within the time a page's read has.
func askGitHub[Q, R any](ctx context.Context, g GitHub, read func(GitHub, context.Context, *connect.Request[Q]) (*connect.Response[R], error), q *Q) (*R, error) {
	if g == nil {
		return nil, fmt.Errorf("%w: GitHub is unavailable", ErrFailedPrecondition)
	}
	ctx, cancel := context.WithTimeout(ctx, maxReadTime)
	defer cancel()
	res, err := read(g, ctx, connect.NewRequest(q))
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
	}
	return res.Msg, nil
}

func (m *Manager) detailDestination(ctx context.Context, caller navigationCaller, command, repo string, number int32, link, head string) (FrontendResult, error) {
	copyBranch := command == "pr.branch.copy"
	if copyBranch && !gh.IsCommitSHA(head) {
		return FrontendResult{}, fmt.Errorf("%w: expected the full pull request head SHA", ErrInvalidArgument)
	}
	if !copyBranch {
		u, err := url.Parse(link)
		if err != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") ||
			strings.Contains(link, "\\") || strings.IndexFunc(link, unicode.IsControl) >= 0 {
			return FrontendResult{}, fmt.Errorf("%w: expected an HTTP or HTTPS link without credentials", ErrInvalidArgument)
		}
	}
	res, err := askGitHub(ctx, m.opts.GitHub, GitHub.GetPullRequestDetail, &v1.GetPullRequestDetailRequest{RepoSlug: repo, Number: number})
	if err != nil {
		return FrontendResult{}, err
	}
	d := res.GetDetail()
	pr := d.GetPullRequest()
	if !strings.EqualFold(pr.GetRepoSlug(), repo) || pr.GetNumber() != number {
		return FrontendResult{}, fmt.Errorf("%w: pull request unavailable", ErrFailedPrecondition)
	}
	if copyBranch {
		if !strings.EqualFold(pr.GetHeadSha(), head) || pr.GetHeadRef() == "" || strings.IndexFunc(pr.GetHeadRef(), unicode.IsControl) >= 0 {
			return FrontendResult{}, fmt.Errorf("%w: branch unavailable or head changed, refresh the pull request", ErrFailedPrecondition)
		}
		raw, err := json.Marshal(pr.GetHeadRef())
		return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: raw}}, err
	}
	if !detailContains(d, link) {
		return FrontendResult{}, fmt.Errorf("%w: link unavailable, refresh the pull request", ErrFailedPrecondition)
	}
	raw, err := json.Marshal(struct {
		URL    string `json:"url"`
		Caller string `json:"caller"`
	}{link, caller.name})
	return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: raw}}, err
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
