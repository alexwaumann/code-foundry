// Package pr creates and opens the pull request of a checkout's branch. Each is one
// operation that needs Git, GitHub and, to open, a browser, so it belongs to none of their
// stores: it runs in the checkout's turn (gitops.Manager.Do) and asks the others from there.
//
// Opening a pull request whose URL is known needs no checkout: that is desktop's OpenURL.
package pr

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

// Workflows are the pull request workflows. The daemon's implementation is *Coordinator; a
// fake lives in prtest. A failed one is an op with State Failed, not an error.
type Workflows interface {
	// Create pushes the branch checked out in o.WorktreePath and creates its pull request.
	Create(ctx context.Context, o CreateOptions) (operation.Op, error)
	// Open opens the pull request of the branch checked out in worktreePath in the browser.
	Open(ctx context.Context, worktreePath string) (operation.Op, error)
}

// CreateOptions configures Create.
type CreateOptions struct {
	WorktreePath string
	// Title defaults to the subject of HEAD's commit.
	Title string
	Body  string
	Draft bool
	// Base defaults to the GitHub repository's default branch (gh's default).
	Base string
}

// Git runs a job in a checkout's turn. *gitops.Manager implements it.
type Git interface {
	Do(ctx context.Context, j gitops.Job) (operation.Op, error)
}

// GitHub is what the GitHub store knows without asking GitHub. *gh.Store implements it.
type GitHub interface {
	CachedPullRequests() []gh.PullRequest
}

// Desktop opens a URL as a step of a running operation. *desktop.Manager implements it.
type Desktop interface {
	OpenURLIn(ctx context.Context, r *operation.Run, url string) error
}

// Options configures New. Git, GitHub and Desktop are required.
type Options struct {
	Git     Git
	GitHub  GitHub
	Desktop Desktop
	// Gh is the gh executable. Default: gh.LookPath, looked up each time.
	Gh string
}

// Coordinator is the daemon's Workflows.
type Coordinator struct{ opts Options }

var _ Workflows = (*Coordinator)(nil)

// New returns a Coordinator.
func New(o Options) *Coordinator { return &Coordinator{opts: o} }

// Create implements Workflows: push the branch (setting its upstream if needed), then `gh
// pr create`. An existing pull request for the branch counts as success and returns its URL.
func (c *Coordinator) Create(ctx context.Context, o CreateOptions) (operation.Op, error) {
	return c.opts.Git.Do(ctx, gitops.Job{
		Kind: operation.KindPRCreate, WorktreePath: o.WorktreePath, Title: "Create PR for", Pushes: true,
		Body: func(ctx context.Context, x *gitops.Run) (string, string, error) { return c.create(ctx, x, o) },
	})
}

func (c *Coordinator) create(ctx context.Context, x *gitops.Run, o CreateOptions) (summary, url string, err error) {
	ghBin, err := c.gh()
	if err != nil {
		return "", "", err
	}
	branch, err := x.CurrentBranch(ctx)
	if err != nil {
		return "", "", err
	}
	title := strings.TrimSpace(o.Title)
	if title == "" {
		if title, err = x.HeadSubject(ctx); err != nil {
			return "", "", err
		}
		if title == "" {
			return "", "", errors.New("no title given and HEAD has no commit subject")
		}
	}
	if _, err := x.Push(ctx, branch, false); err != nil {
		return "", "", err
	}
	args := []string{"pr", "create", "--head", branch, "--title", title, "--body", o.Body}
	if o.Draft {
		args = append(args, "--draft")
	}
	if o.Base != "" {
		args = append(args, "--base", o.Base)
	}
	if x.GitHubSlug != "" {
		args = append(args, "--repo", x.GitHubSlug)
	}
	res, err := x.Exec(ctx, operation.Cmd{Name: ghBin, Args: args})
	if err != nil {
		if u, n := findURL(res.Combined); u != "" && strings.Contains(res.Combined, "already exists") {
			return "pull request #" + n + " already exists", u, nil
		}
		return "", "", err
	}
	u, n := findURL(res.Stdout)
	if u == "" {
		return "created pull request", "", nil
	}
	kind := "pull request"
	if o.Draft {
		kind = "draft pull request"
	}
	return fmt.Sprintf("created %s #%s", kind, n), u, nil
}

// Open implements Workflows: find the branch's pull request among those the GitHub store
// has (no gh process), falling back to `gh pr view`, and open it in the default browser.
func (c *Coordinator) Open(ctx context.Context, worktreePath string) (operation.Op, error) {
	return c.opts.Git.Do(ctx, gitops.Job{Kind: operation.KindPROpen, WorktreePath: worktreePath, Title: "Open PR for", Body: c.open})
}

func (c *Coordinator) open(ctx context.Context, x *gitops.Run) (summary, url string, err error) {
	branch, err := x.CurrentBranch(ctx)
	if err != nil {
		return "", "", err
	}
	var u, n string
	if p, ok := openPullRequest(c.opts.GitHub.CachedPullRequests(), x.GitHubSlug, branch); ok {
		u, n = p.URL, strconv.Itoa(p.Number)
		x.Note("# cached open pull request #%s: %s", n, u)
	} else {
		ghBin, err := c.gh()
		if err != nil {
			return "", "", err
		}
		args := []string{"pr", "view", branch, "--json", "url,number", "--jq", ".url"}
		if x.GitHubSlug != "" {
			args = append(args, "--repo", x.GitHubSlug)
		}
		res, err := x.Exec(ctx, operation.Cmd{Name: ghBin, Args: args})
		if err != nil {
			return "", "", err
		}
		if u, n = findURL(res.Stdout); u == "" {
			return "", "", errors.New("gh returned no pull request URL")
		}
	}
	if err := c.opts.Desktop.OpenURLIn(ctx, x.Run, u); err != nil {
		return "", u, err
	}
	return "opened pull request #" + n, u, nil
}

// openPullRequest returns the open pull request whose head is branch in slug, the most
// recently updated one. A fork's branch of the same name is another branch.
func openPullRequest(prs []gh.PullRequest, slug, branch string) (best gh.PullRequest, found bool) {
	if slug == "" {
		return gh.PullRequest{}, false
	}
	for _, p := range prs {
		if p.State != gh.PullRequestOpen || p.IsCrossRepository || p.URL == "" || p.Number <= 0 ||
			p.HeadRef != branch || !strings.EqualFold(p.Repo, slug) {
			continue
		}
		if !found || p.UpdatedAt.After(best.UpdatedAt) || (p.UpdatedAt.Equal(best.UpdatedAt) && p.Number > best.Number) {
			best, found = p, true
		}
	}
	return best, found
}

// gh returns the gh executable.
func (c *Coordinator) gh() (string, error) {
	if c.opts.Gh != "" {
		return c.opts.Gh, nil
	}
	p, err := gh.LookPath()
	if err != nil {
		return "", errors.New("gh is not installed (brew install gh)")
	}
	return p, nil
}

var prURL = regexp.MustCompile(`https://\S+/pull/(\d+)`)

// findURL returns the last pull request URL in gh's output and its number.
func findURL(out string) (url, number string) {
	m := prURL.FindAllStringSubmatch(out, -1)
	if len(m) == 0 {
		return "", ""
	}
	last := m[len(m)-1]
	return last[0], last[1]
}
