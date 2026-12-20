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
	"time"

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

// GitHub is the part of the GitHub store that the workflows need. *gh.Store implements it.
type GitHub interface {
	// CachedPullRequests are those the store knows, without asking GitHub.
	CachedPullRequests() []gh.PullRequest
	// PullRequestOpened returns once a pull request that was just created is in the lists.
	PullRequestOpened(ctx context.Context, slug string, number int) error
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
	// Gh is the gh executable (advanced.gh_path). Default: gh.LookPath, looked up each time.
	Gh string
}

// Coordinator is the daemon's Workflows.
type Coordinator struct{ opts Options }

var _ Workflows = (*Coordinator)(nil)

// New returns a Coordinator.
func New(o Options) *Coordinator { return &Coordinator{opts: o} }

// errNotOnGitHub refuses a checkout before anything is pushed. gh would otherwise look for a
// repository among the checkout's other remotes.
var errNotOnGitHub = errors.New("this repository is not on GitHub: its origin is no github.com repository")

// Create implements Workflows: push the branch under its own name (setting its upstream if
// needed), then `gh pr create`. On the base or the default branch it is refused before
// anything is pushed (push). An existing pull request for the branch counts as success and returns its URL.
// When only the push worked, the failure's summary says both.
func (c *Coordinator) Create(ctx context.Context, o CreateOptions) (operation.Op, error) {
	return c.opts.Git.Do(ctx, gitops.Job{
		Kind: operation.KindPRCreate, WorktreePath: o.WorktreePath, Title: "Create PR for", Pushes: true,
		Body: func(ctx context.Context, x *gitops.Run) (string, string, error) { return c.create(ctx, x, o) },
	})
}

func (c *Coordinator) create(ctx context.Context, x *gitops.Run, o CreateOptions) (summary, url string, err error) {
	if x.GitHubSlug == "" {
		return "", "", errNotOnGitHub
	}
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
	pushed, err := push(ctx, x, branch, o.Base)
	if err != nil {
		return "", "", err
	}
	if summary, url, err = c.createPushed(ctx, x, ghBin, branch, title, o); err != nil && pushed != gitops.UpToDate {
		// The branch is on GitHub now, whatever became of the rest.
		return "", "", fmt.Errorf("%s, but creating the pull request failed: %w", pushed, reason(err))
	}
	if err == nil {
		c.list(ctx, x, url)
	}
	return summary, url, err
}

// push brings branch to GitHub under its own name. The base and the default branch are where
// a pull request's commits go once they are reviewed, so nothing is ever pushed to those.
func push(ctx context.Context, x *gitops.Run, branch, base string) (string, error) {
	def, err := x.DefaultBranch(ctx)
	if err != nil {
		return "", err
	}
	const first = "nothing was pushed. Make a branch for your commits first (git switch -c <name>), then create the pull request"
	switch {
	case branch == def && (base == "" || base == def):
		return "", fmt.Errorf("you are on %s, the default branch: %s", branch, first)
	case branch == base:
		return "", fmt.Errorf("you are on %s, the base branch: %s", branch, first)
	case branch == def && !x.OnOrigin(ctx, branch):
		return "", fmt.Errorf("you are on %s, the default branch, with commits that origin does not have: %s", branch, first)
	case branch == def: // a release: what is on main already, into another branch
		return gitops.UpToDate, nil
	}
	return x.PushOwn(ctx, branch)
}

// listTime is how long Create waits for its pull request to be in the lists. It exists by
// then, so nothing of that fails the operation: the store goes on reading it, and the poll
// that follows every push finds it too.
const listTime = 5 * time.Second

// list has the GitHub store read the pull request at url, so that whoever hears that the
// operation is done finds it in the lists.
func (c *Coordinator) list(ctx context.Context, x *gitops.Run, url string) {
	_, n := findURL(url)
	number, err := strconv.Atoi(n)
	if err != nil {
		return // gh did not say which it is
	}
	ctx, cancel := context.WithTimeout(ctx, listTime)
	defer cancel()
	if err := c.opts.GitHub.PullRequestOpened(ctx, x.GitHubSlug, number); err != nil {
		x.Note("# reading the new pull request failed: %v", err)
	}
}

// lookTime is how much of the operation's time is kept from gh pr create, for what follows
// when it does not answer.
const lookTime = 15 * time.Second

// createPushed creates the pull request of branch, which is on GitHub. It asks for it once:
// when gh cannot say what came of that, it looks.
func (c *Coordinator) createPushed(ctx context.Context, x *gitops.Run, ghBin, branch, title string, o CreateOptions) (summary, url string, err error) {
	args := []string{"pr", "create", "--head", branch, "--title", title, "--body", o.Body}
	if o.Draft {
		args = append(args, "--draft")
	}
	where := []string{"--repo", x.GitHubSlug}
	if o.Base != "" {
		where = append([]string{"--base", o.Base}, where...)
	}
	createCtx, cancel := ctx, context.CancelFunc(func() {})
	if d, ok := ctx.Deadline(); ok {
		createCtx, cancel = context.WithDeadline(ctx, d.Add(-lookTime))
	}
	defer cancel()
	res, err := x.Exec(createCtx, operation.Cmd{Name: ghBin, Args: append(args, where...)})
	switch {
	case err == nil:
		u, n := findURL(res.Stdout)
		if u == "" {
			return "created pull request", "", nil
		}
		kind := "pull request"
		if o.Draft {
			kind = "draft pull request"
		}
		return fmt.Sprintf("created %s #%s", kind, n), u, nil
	case strings.Contains(res.Combined, "already exists"):
		if u, n := findURL(res.Combined); u != "" {
			return "pull request #" + n + " already exists", u, nil
		}
		return "", "", err
	case ctx.Err() != nil || refused(res.Combined):
		return "", "", err
	case createCtx.Err() != nil:
		err = errors.New("no answer in time")
	}
	u, n, lookErr := look(ctx, x, ghBin, branch, where)
	switch {
	case lookErr != nil:
		return "", "", fmt.Errorf("%w; it may exist all the same: looking for it failed (%v)", err, lookErr)
	case u == "":
		return "", "", fmt.Errorf("%w; GitHub has no open pull request for %s", err, branch)
	}
	return fmt.Sprintf("pull request #%s is open, although gh pr create reported: %v", n, reason(err)), u, nil
}

// refused reports whether a failed gh pr create says why GitHub created nothing. Anything
// else (a gateway's error, a lost connection) leaves open what GitHub did.
func refused(out string) bool {
	return refusal.MatchString(out) && !strings.Contains(out, "GraphQL: Something went wrong")
}

var refusal = regexp.MustCompile(`GraphQL: |HTTP 4\d\d|gh auth login`)

// look returns the open pull request whose head is branch, if any. A fork's branch of the
// same name is another branch.
func look(ctx context.Context, x *gitops.Run, ghBin, branch string, where []string) (url, number string, err error) {
	ctx, cancel := context.WithTimeout(ctx, lookTime-5*time.Second)
	defer cancel()
	args := []string{"pr", "list", "--head", branch, "--json", "url,isCrossRepository", "--jq", "first(.[] | select(.isCrossRepository | not) | .url)"}
	res, err := x.Exec(ctx, operation.Cmd{Name: ghBin, Args: append(args, where...)})
	url, number = findURL(res.Stdout)
	return url, number, err
}

// reason drops gh's own words for what the summary says already.
func reason(err error) error {
	if s, ok := strings.CutPrefix(err.Error(), "pull request create failed: "); ok {
		return errors.New(s)
	}
	return err
}

// Open implements Workflows: find the branch's pull request among those the GitHub store
// has (no gh process), falling back to `gh pr view`, and open it in the default browser.
func (c *Coordinator) Open(ctx context.Context, worktreePath string) (operation.Op, error) {
	return c.opts.Git.Do(ctx, gitops.Job{Kind: operation.KindPROpen, WorktreePath: worktreePath, Title: "Open PR for", Body: c.open})
}

func (c *Coordinator) open(ctx context.Context, x *gitops.Run) (summary, url string, err error) {
	if x.GitHubSlug == "" {
		return "", "", errNotOnGitHub
	}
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
		args := []string{"pr", "view", branch, "--json", "url,number", "--jq", ".url", "--repo", x.GitHubSlug}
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
