package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"text/tabwriter"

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

// GitOpsBackend is what the git.*, pr.*, worktree.open.* and url.open commands need of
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
	// ListEditorApps does not list is INVALID_ARGUMENT.
	App string
}

// DesktopBackend is what the commands that open something in another app (worktree.open.editor,
// worktree.reveal, workspace.open.editor, url.open) need of internal/api's GitOps.
type DesktopBackend interface {
	OpenEditor(context.Context, OpenEditorParams) (*v1.GitOp, error)
	Reveal(ctx context.Context, worktreePath, file string) (*v1.GitOp, error)
	OpenUrl(ctx context.Context, url string) (*v1.GitOp, error)
	ListEditorApps(context.Context, *connect.Request[v1.ListEditorAppsRequest]) (*connect.Response[v1.ListEditorAppsResponse], error)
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

// outsideErr is how git.* and pr.* refuse a directory no registered project contains:
// an *ArgError on --worktree (exit 2), naming the directory and what to do instead.
func outsideErr(c Context) error {
	return InvalidArg("worktree", "%s %s: run it inside a project's worktree, or pass --worktree", c.ActiveWorktreePath, notInProject)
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
// project is a usage mistake (outsideErr); the rest are ErrUnavailable with the reason.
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
	return fmt.Errorf("%w: %s", ErrUnavailable, why)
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

// RegisterGitOps registers git.fetch, git.pull, git.push, pr.create, worktree.open.editor,
// editor.list, worktree.reveal, and url.open. pr.open is a view's (commands_pr_open.go).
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
	// A directory outside every project is available, so that Run refuses it as a usage
	// mistake (outsideErr) rather than the registry as unavailable. Only the CLI sends one.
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
	fileArg := ArgSpec{Name: "file", Type: Path, Description: "A file to open instead of the worktree"}
	return r.RegisterAll(append(needs(b,
		Command{
			Name:  "git.fetch",
			JSON:  gitOperationJSON,
			Title: "Git: Fetch",
			Description: "Fetch from the remote and prune deleted branches (git fetch --prune). With --project: in its main checkout " +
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
			Name:        "git.pull",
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
			Name:        "git.push",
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
			Name:        "pr.create",
			JSON:        reflect.TypeFor[PullRequestCreated](),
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
				if op, ok := r.JSON.(GitOperation); ok {
					r.JSON = PullRequestCreated{GitOperation: op, ThreadLink: link}
				}
				return withThreadLink(r, line, link), nil
			}),
		},
		Command{
			Name:        "worktree.open.editor",
			JSON:        gitOperationJSON,
			Title:       "Open Worktree in Editor",
			Description: "Open the worktree, or one file of it, in the configured editor (default: $VISUAL/$EDITOR if it is a GUI editor, else Cursor, VS Code, Zed, or Sublime Text).",
			Category:    "Worktree",
			Keybindings: []string{"cmd+shift+o"},
			Args: []ArgSpec{cwdWT, fileArg, {Name: "line", Type: Int, Description: "Line to open the file at (VS Code, Cursor, Windsurf, Zed, Sublime Text)"},
				{Name: "app", Type: String, Description: "Open with this installed editor app instead: its bundle id (`editor list` lists them); --line is then ignored"}},
			When: hasActiveWorktree,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if a.Int("line") < 0 {
					return Result{}, InvalidArg("line", "line %d is negative", a.Int("line"))
				}
				res, err := b.OpenEditor(ctx, OpenEditorParams{
					WorktreePath: a.Path("worktree"), File: a.Path("file"), Line: uint32(a.Int("line")), App: strings.TrimSpace(a.String("app")),
				})
				return gitOperation(opResult(res, err))
			},
		},
		Command{
			Name:        "worktree.reveal",
			JSON:        gitOperationJSON,
			Title:       "Open Worktree in Finder",
			Description: "Show the worktree folder, or one file of it, in Finder.",
			Category:    "Worktree",
			Args:        []ArgSpec{cwdWT, fileArg},
			When:        hasActiveWorktree,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.Reveal(ctx, a.Path("worktree"), a.Path("file"))
				return gitOperation(opResult(res, err))
			},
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
	), editorListCommand(r))...)
}

// editorListCommand is editor.list, a read that needs no backend.
func editorListCommand(r *Registry) Command {
	return Command{
		Name:         "editor.list",
		JSON:         reflect.TypeFor[pageapi.EditorListResult](),
		NoIndex:      true,
		NoPalette:    true,
		ReadOnly:     true,
		Title:        "List Editor Apps",
		Description:  "List the editors installed as apps (VS Code, Cursor, Zed, Devin, Sublime Text, JetBrains IDEs, Xcode) that `worktree open editor --app` opens with.",
		Category:     "Worktree",
		NoKeybinding: true,
		Args:         []ArgSpec{{Name: "refresh", Type: Bool, Description: "Look for installed apps again instead of using the list found earlier"}},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			// One read, which the text shows and --json is.
			list, err := readOnce[pageapi.EditorListResult](ctx, r, uctx, "editor.list", a, nil)
			if err != nil {
				return Result{}, err
			}
			return Result{Message: formatEditorApps(list.Items), JSON: list}, nil
		},
	}
}

// formatEditorApps is editor.list's table.
func formatEditorApps(apps []pageapi.EditorApp) string {
	if len(apps) == 0 {
		return "no known editor app found in /Applications or ~/Applications"
	}
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "NAME\tBUNDLE ID\tPATH")
	for _, a := range apps {
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\n", a.Name, a.BundleID, a.Path)
	}
	_ = tw.Flush()
	return strings.TrimRight(sb.String(), "\n")
}
