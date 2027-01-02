package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// CreatePullRequestParams is what GitOps.CreatePullRequest takes.
type CreatePullRequestParams struct {
	WorktreePath string
	// Default: the subject of the branch's last commit.
	Title string
	Body  string
	Draft bool
	// Base branch. Default: the repository's default branch on GitHub.
	Base string
}

// GitOpsBackend is what the git.*, pr.*, file.open-in and url.open commands need of
// internal/api's GitOps.
type GitOpsBackend interface {
	Fetch(ctx context.Context, worktreePath, remote, branch string) (*v1.GitOp, error)
	Pull(ctx context.Context, worktreePath string, rebase bool) (*v1.GitOp, error)
	Push(ctx context.Context, worktreePath string, forceWithLease bool) (*v1.GitOp, error)
	CreatePullRequest(context.Context, CreatePullRequestParams) (*v1.GitOp, error)
	OpenPullRequest(ctx context.Context, worktreePath string) (*v1.GitOp, error)
	DesktopBackend
}

// OpenEditorParams is what GitOps.OpenEditor takes.
type OpenEditorParams struct {
	WorktreePath string
	// Optional file to open instead of the folder: absolute, or relative to
	// WorktreePath. Must be under the home directory.
	File string
	// 1-based line to open file at; 0 for none. VS Code, Cursor and Windsurf get
	// `-g file:line`, Zed and Sublime Text `file:line`; other editors only the file.
	Line uint32
	// The bundle id of an installed editor app (EditorApp.BundleID) to open with
	// (`open -b`) instead of the configured editor; line is then ignored. An id
	// file.apps does not list is INVALID_ARGUMENT.
	App string
}

// DesktopBackend is what the commands that open something in another app (file.open-in,
// url.open) need of internal/api's GitOps.
type DesktopBackend interface {
	OpenEditor(context.Context, OpenEditorParams) (*v1.GitOp, error)
	Reveal(ctx context.Context, worktreePath, file string) (*v1.GitOp, error)
	OpenUrl(ctx context.Context, url string) (*v1.GitOp, error)
}

// GitOpsDeps are the git operation commands' dependencies.
type GitOpsDeps struct {
	// Backend runs the operations. Nil registers the commands failing with Unimplemented.
	Backend GitOpsBackend
	// GitHubSlug returns the GitHub "owner/name" of the context's worktree (or project), or
	// "". pr.create and pr.open are available only when it is non-empty. Nil means never.
	GitHubSlug func(Context) string
	// LocalOnly reports whether the context's worktree (or project) belongs to a project
	// with no git remote. git.fetch, git.pull, git.push, pr.create and pr.open are
	// unavailable then. Nil means never.
	LocalOnly func(Context) bool
	// NotGit reports a project without git: git.fetch, git.pull, git.push, pr.create and
	// pr.open are unavailable there, explained as such rather than as a missing remote. Nil means
	// never.
	NotGit NotGitFunc
	// Outside reports a worktree path in no registered project (a directory the CLI ran
	// from that the app does not know): git.* and pr.* refuse it as a usage mistake that
	// names the directory, as terminal.new and action.* do, rather than say it has no
	// remote or is not on GitHub, or run git there. Nil means never.
	Outside func(Context) bool
	// Link links the pull request pr.create opens (or finds open) to the thread that ran
	// it (pr_link_caller.go). Nil links nothing.
	Link PullRequestLinkBackend
	// Projects reads a project's status again, after git.fetch --project fetched in its main
	// checkout. Nil: git.fetch --project fails with Unimplemented.
	Projects ProjectRefresher
}

// ProjectRefresher lists the projects and reads one's Git status again now (api.Project).
type ProjectRefresher interface {
	ProjectLister
	Refresh(ctx context.Context, id string) error
}

// noRemote is why remote operations are unavailable in a local-only repository.
const noRemote = "repository has no remote"

// noGitHub is why pr.* operations are unavailable in a repository whose remote is not GitHub's.
const noGitHub = "repository is not on GitHub"

// outsideErr is how git.* and pr.* refuse a directory no registered project contains, such as a
// worktree removed meanwhile: not-found (exit 1), naming the directory and what to do instead.
// The call is well formed; there is no worktree of the app's there.
func outsideErr(c Context) error {
	return connect.NewError(connect.CodeNotFound, fmt.Errorf("%s %s: run it inside a project's worktree, or pass --worktree", c.ActiveWorktreePath, notInProject))
}

func hasActiveWorktree(c Context) bool { return c.ActiveWorktreePath != "" }

// opResult turns a GitOpsBackend answer into the command's result (see gitOpResult).
func opResult(op *v1.GitOp, err error) (Result, error) {
	if err != nil {
		return Result{}, err
	}
	return gitOpResult(op)
}

// gitOpResult turns a finished operation into the command's result. A failed op is an
// error that carries the op as a Connect error detail, so the GUI (which already shows
// the op from its gitops events) can tell it apart from a request that never ran.
func gitOpResult(op *v1.GitOp) (Result, error) {
	if op.GetState() == v1.GitOpState_GIT_OP_STATE_SUCCEEDED {
		msg := op.GetSummary()
		if u := op.GetUrl(); u != "" && !strings.Contains(msg, u) {
			msg += ": " + u
		}
		return Result{Message: msg, JSON: op}, nil
	}
	msg := op.GetTitle() + " failed: " + op.GetSummary()
	if out := tailLines(op.GetOutput(), 20); out != "" {
		msg += "\n\n" + out
	}
	ce := connect.NewError(connect.CodeUnknown, errors.New(msg))
	if d, derr := connect.NewErrorDetail(op); derr == nil {
		ce.AddDetail(d)
	}
	return Result{}, ce
}

// tailLines returns the last n lines of s, trimmed.
func tailLines(s string, n int) string {
	ls := strings.Split(strings.TrimRight(s, "\n"), "\n")
	if len(ls) > n {
		ls = append([]string{"…"}, ls[len(ls)-n:]...)
	}
	return strings.TrimSpace(strings.Join(ls, "\n"))
}

// GitHubCheck is why pr.open --browser cannot open the branch's pull request of the context's
// worktree, nil when it can: the refusals pr.open had as a git command. A directory in no
// project is not found (outsideErr); the rest are ErrNotApplicable with the reason.
func (d GitOpsDeps) GitHubCheck(c Context) error {
	var why string
	switch {
	case !hasActiveWorktree(c):
		return InvalidArg("worktree", "needs a worktree whose branch's pull request to open, or the pull request's number")
	case d.Outside != nil && d.Outside(c):
		return outsideErr(c)
	case d.NotGit.or()(c):
		why = notGitReason
	case d.LocalOnly != nil && d.LocalOnly(c):
		why = noRemote
	case d.GitHubSlug == nil || d.GitHubSlug(c) == "":
		why = noGitHub
	default:
		return nil
	}
	return NotApplicable("%w: %s", ErrNotApplicable, why)
}

// fetchProject is git.fetch --project: a fetch in the project's main checkout when it has a
// remote, as the GUI's Refresh did, then its status read again. A fetch that failed still has the
// status read again, and is the command's failure.
func fetchProject(ctx context.Context, b GitOpsBackend, projects ProjectRefresher, id string) (Result, error) {
	if projects == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("projects are not configured"))
	}
	if id == "" {
		return Result{}, InvalidArg("project", "name a worktree or a project")
	}
	list, err := projects.List(ctx)
	if err != nil {
		return Result{}, err
	}
	var main string
	name := id
	for _, p := range list {
		if p.GetId() == id {
			name = p.GetName()
			if p.GetGit() && len(p.GetRemotes()) > 0 {
				main = p.GetPath()
			}
		}
	}
	var fetched Result
	var fetchErr error
	if main != "" {
		fetched, fetchErr = gitOperation(opResult(b.Fetch(ctx, main, "", "")))
	}
	if err := projects.Refresh(ctx, id); err != nil {
		return Result{}, err
	}
	switch {
	case fetchErr != nil:
		return Result{}, fetchErr
	case main == "":
		return Result{Message: "read the status of " + name + " again"}, nil
	}
	fetched.Message += "; read the status of " + name + " again"
	return fetched, nil
}

// RegisterGitOps registers git.fetch, git.pull, git.push, pr.create and url.open. pr.open is a view's (commands_pr_open.go).
func RegisterGitOps(r *Registry, d GitOpsDeps) error {
	b := d.Backend
	slug := d.GitHubSlug
	if slug == nil {
		slug = func(Context) string { return "" }
	}
	localOnly := d.LocalOnly
	if localOnly == nil {
		localOnly = func(Context) bool { return false }
	}
	notGit := d.NotGit.or()
	outside := d.Outside
	if outside == nil {
		outside = func(Context) bool { return false }
	}
	// A directory outside every project is available, so that Run refuses it as not found
	// (outsideErr) rather than the registry as not applicable. Only the CLI sends one.
	isOutside := func(c Context) bool { return hasActiveWorktree(c) && outside(c) }
	hasRemote := func(c Context) bool {
		return isOutside(c) || (hasActiveWorktree(c) && !notGit(c) && !localOnly(c))
	}
	hasGitHub := func(c Context) bool { return isOutside(c) || (hasRemote(c) && slug(c) != "") }
	// guard runs a git.* or pr.* command once its worktree is known to be in a project.
	guard := func(run func(context.Context, Context, Args) (Result, error)) func(context.Context, Context, Args) (Result, error) {
		return func(ctx context.Context, c Context, a Args) (Result, error) {
			if isOutside(c) {
				return Result{}, outsideErr(c)
			}
			return run(ctx, c, a)
		}
	}
	// whyNoGitHub explains an unavailable pr.* command once a worktree is known.
	whyNoGitHub := func(c Context) string {
		switch {
		case !hasActiveWorktree(c):
			return ""
		case notGit(c):
			return notGitReason
		case localOnly(c):
			return noRemote
		case slug(c) == "":
			return noGitHub
		}
		return ""
	}
	whyNoRemote := func(c Context) string {
		switch {
		case !hasActiveWorktree(c):
			return ""
		case notGit(c):
			return notGitReason
		case localOnly(c):
			return noRemote
		}
		return ""
	}
	wt := ArgSpec{Name: "worktree", Type: Path, Required: true, Context: ContextWorktree, Description: "Worktree path"}
	// git.*, pr.* and worktree.* run from a worktree on the CLI act on it; a subdirectory
	// resolves to the worktree containing it (gitops.Manager.ProjectFor), and the backend
	// runs git there, which finds the worktree's top level itself. It is the directory,
	// never the calling thread's worktree: a workspace thread may be working in another repo.
	cwdWT := wt
	cwdWT.DefaultToCwd = true
	cwdWT.Description = "Worktree path (CLI default: the working directory)"
	// git.fetch takes a worktree or a project: Run asks for one of them.
	fetchWT := cwdWT
	fetchWT.Required = false
	return r.RegisterAll(needs(b,
		Command{
			Name: "git.fetch",
			Page: &PageAction{
				Changes: []string{"diff.file", "diff.get", "git.branch.list", "worktree.list"},
				// The operation gets 3 minutes, after those before it in the checkout.
				Takes: 5 * time.Minute,
			},
			JSON:  gitOperationJSON,
			Title: "Git: Fetch",
			Description: "Fetch from the remote and prune deleted branches (`git fetch --prune`). With --project: in its main checkout " +
				"if it has a remote, then read the status of all its checkouts again (also of a project without a remote or without git).",
			Category: "Git",
			Args: []ArgSpec{fetchWT,
				{Name: "project", Type: String, Context: ContextProject, ID: ProjectID, Description: "A project instead: " + ProjectRefHelp},
			},
			// A worktree without a remote has nothing to fetch: its project is read again
			// ("Refresh Project Status").
			When:           func(c Context) bool { return hasRemote(c) || hasProject(c) },
			WhyUnavailable: whyNoRemote,
			// Reading a project's status again has its own title, key and place in the palette:
			// under Project.
			Rows: []Row{{Args: map[string]string{"project": activeWord}, Title: "Refresh Project Status", Category: "Project"}},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if a.Given("project") || !hasRemote(c) {
					return fetchProject(ctx, b, d.Projects, a.String("project"))
				}
				return guard(func(ctx context.Context, _ Context, a Args) (Result, error) {
					res, err := b.Fetch(ctx, a.Path("worktree"), "", "")
					return gitOperation(opResult(res, err))
				})(ctx, c, a)
			},
		},
		Command{
			Name: "git.pull",
			Page: &PageAction{
				Changes: []string{"diff.file", "diff.get", "git.branch.list", "worktree.list"},
				// The operation gets 3 minutes, after those before it in the checkout.
				Takes: 5 * time.Minute,
			},
			JSON:        gitOperationJSON,
			Title:       "Git: Pull",
			Description: "Pull the upstream branch, fast-forward only unless --rebase. A conflicting rebase is aborted.",
			Category:    "Git",
			Args: []ArgSpec{cwdWT,
				{Name: "rebase", Type: Bool, Description: "Rebase local commits onto the upstream instead of requiring a fast-forward"},
			},
			When:           hasRemote,
			WhyUnavailable: whyNoRemote,
			Run: guard(func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Pull(ctx, a.Path("worktree"), a.Bool("rebase"))
				return gitOperation(opResult(res, err))
			}),
		},
		Command{
			Name: "git.push",
			Page: &PageAction{
				Changes: []string{"diff.file", "diff.get", "git.branch.list", "worktree.list"},
				// The operation gets 3 minutes, after those before it in the checkout.
				Takes: 5 * time.Minute,
			},
			JSON:        gitOperationJSON,
			Title:       "Git: Push",
			Description: "Push the current branch; a branch without upstream is pushed to origin and tracks it.",
			Category:    "Git",
			Args: []ArgSpec{cwdWT,
				{Name: "force-with-lease", Type: Bool, Description: "Overwrite the remote branch if it is where we last saw it"},
			},
			When:           hasRemote,
			WhyUnavailable: whyNoRemote,
			Run: guard(func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Push(ctx, a.Path("worktree"), a.Bool("force-with-lease"))
				return gitOperation(opResult(res, err))
			}),
		},
		Command{
			Name: "pr.create",
			// It links the pull request to the thread it is for (pr.get's of its branch, and its work).
			Page: &PageAction{
				Changes: []string{"diff.file", "diff.get", "git.branch.list", "pr.get", "pr.list", "thread.list", "worktree.list"},
				// The push and gh pr create get 3 minutes, after those before them in the checkout.
				Takes: 5 * time.Minute,
			},
			JSON:        reflect.TypeFor[pageapi.PullRequestCreated](),
			Title:       "Create Pull Request",
			Description: "Push the branch under its own name and open a GitHub pull request for it (gh pr create); refused, with nothing pushed, on the default or the base branch. The pull request (or the branch's open one) is linked to the thread that ran it, as thread.pr.link.",
			Category:    "Pull Request",
			Args: []ArgSpec{cwdWT,
				{Name: "title", Type: String, Description: "Title (default: the last commit's subject)"},
				{Name: "body", Type: String, FileOrStdin: true, Description: "Description (Markdown)" + FileInput},
				{Name: "draft", Type: Bool, Description: "Open as a draft"},
				{Name: "base", Type: String, Description: "Base branch (default: the repository's default branch)"},
			},
			When:           hasGitHub,
			WhyUnavailable: whyNoGitHub,
			Run: guard(func(ctx context.Context, uctx Context, a Args) (Result, error) {
				res, err := b.CreatePullRequest(ctx, CreatePullRequestParams{
					WorktreePath: a.Path("worktree"), Title: a.String("title"), Body: a.String("body"), Draft: a.Bool("draft"), Base: a.String("base"),
				})
				r, err := gitOperation(opResult(res, err))
				if err != nil {
					return r, err
				}
				line, link := linkCallerPR(ctx, d.Link, uctx, res.GetUrl())
				if op, ok := r.JSON.(pageapi.GitOp); ok {
					r.JSON = pageapi.PullRequestCreated{GitOp: op, ThreadLink: link}
				}
				return withThreadLink(r, line, link), nil
			}),
		},
		Command{
			Name:         "url.open",
			JSON:         NoJSON,
			NoPalette:    true,
			Title:        "Open URL in Browser",
			Description:  "Open an http(s) URL in the default browser.",
			Category:     "View",
			NoKeybinding: true,
			Args:         []ArgSpec{{Name: "url", Type: String, Required: true, Positional: true, Description: "http or https URL"}},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.OpenUrl(ctx, a.String("url"))
				done, err := opResult(res, err)
				return Result{Message: done.Message}, err
			},
		},
	)...)
}
