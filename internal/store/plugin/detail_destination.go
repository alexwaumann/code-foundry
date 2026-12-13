package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"unicode"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// Project only the fields that can supply a browser or clipboard destination.
// A page can name a candidate, but cannot turn a gesture into an arbitrary
// external launch or clipboard write.
type linkedComment struct{ URL, Body, AuthorAvatarURL string }

type linkedDetail struct {
	PullRequest struct {
		RepoSlug, HeadRef, HeadSHA string
		Number                     int32
	}
	Body          string
	Reviewers     []struct{ AvatarURL string }
	Checks        []struct{ URL string }
	Commits       []struct{ SHA string }
	Comments      []linkedComment
	ReviewThreads []struct{ Comments []linkedComment }
}

func (m *Manager) detailDestination(ctx context.Context, caller navigationCaller, command, repo string, number int32, link, head string) (FrontendResult, error) {
	if !caller.detail {
		return FrontendResult{}, fmt.Errorf("%w: this action also needs pr.detail", ErrFailedPrecondition)
	}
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
	snapshot := m.readResource(ctx, ResourceQuery{Name: "pr.detail", Repo: repo, Number: number})
	if snapshot.Err != nil {
		return FrontendResult{}, snapshot.Err
	}
	var result struct{ Detail linkedDetail }
	if err := json.Unmarshal(snapshot.Data, &result); err != nil {
		return FrontendResult{}, fmt.Errorf("%w: cannot read pull request", ErrFailedPrecondition)
	}
	d := &result.Detail
	pr := d.PullRequest
	if !strings.EqualFold(pr.RepoSlug, repo) || pr.Number != number {
		return FrontendResult{}, fmt.Errorf("%w: pull request unavailable", ErrFailedPrecondition)
	}
	if copyBranch {
		if !strings.EqualFold(pr.HeadSHA, head) || pr.HeadRef == "" || strings.IndexFunc(pr.HeadRef, unicode.IsControl) >= 0 {
			return FrontendResult{}, fmt.Errorf("%w: branch unavailable or head changed, refresh the pull request", ErrFailedPrecondition)
		}
		raw, err := json.Marshal(pr.HeadRef)
		return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: raw}}, err
	}
	if !d.contains(link) {
		return FrontendResult{}, fmt.Errorf("%w: link unavailable, refresh the pull request", ErrFailedPrecondition)
	}
	raw, err := json.Marshal(struct {
		URL    string `json:"url"`
		Caller string `json:"caller"`
	}{link, caller.name})
	return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: raw}}, err
}

func (d *linkedDetail) contains(link string) bool {
	for _, c := range d.Checks {
		if c.URL == link {
			return true
		}
	}
	for _, c := range d.Commits {
		if gh.IsCommitSHA(c.SHA) && link == "https://github.com/"+d.PullRequest.RepoSlug+"/commit/"+c.SHA {
			return true
		}
	}
	if markdownContains(d.Body, link) || commentsContain(d.Comments, link) {
		return true
	}
	for _, t := range d.ReviewThreads {
		if commentsContain(t.Comments, link) {
			return true
		}
	}
	return false
}

func commentsContain(comments []linkedComment, link string) bool {
	for _, c := range comments {
		if c.URL == link || markdownContains(c.Body, link) {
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
