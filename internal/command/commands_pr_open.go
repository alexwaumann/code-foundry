package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// PullRequestBrowser opens a pull request on GitHub in the default browser (internal/api's
// GitOps): the branch's of a worktree, or any page of GitHub.
type PullRequestBrowser interface {
	OpenPullRequest(ctx context.Context, worktreePath string) (*v1.GitOp, error)
	OpenUrl(ctx context.Context, url string) (*v1.GitOp, error)
}

// prOpenCommand is pr.open: a pull request in a tab, or on GitHub with --browser. The names
// it took the place of are in renamed.go.
func (d ViewDeps) prOpenCommand() Command {
	return Command{
		Name:  "pr.open",
		JSON:  reflect.TypeFor[pageapi.NavigationResult](),
		Title: "Open Pull Request",
		Description: "Open a pull request in a tab " + openLead +
			"the pull request's summary, checks, reviews, timeline and changed files, with Merge and Review. " +
			"With --repo and no thread, any pull request GitHub shows you, in a tab of no thread in the user's current space, as the Pull Requests page opens one. " +
			"With --browser it opens on GitHub instead: the one named, or without a number the branch's of the worktree.",
		Category:     "Pull Request",
		NoPalette:    true,
		NoKeybinding: true,
		// Any caller: with no thread, --repo names the pull request (Run refuses neither).
		Args: []ArgSpec{
			{Name: "number", Type: Int, Positional: true,
				Description: "Pull request number: one the thread links, else one in its project's GitHub repository (with --repo: one there). Left out with --browser: the worktree's branch's"},
			{Name: "repo", Type: String,
				Description: `GitHub repository, "owner/name", of the pull request: with no thread, its tab is one of no thread; with one, it names the repository instead of the thread's links and project`},
			{Name: "worktree", Type: Path, Context: ContextWorktree, DefaultToCwd: true, CLIOnly: true,
				Description: "With --browser and no number: the worktree whose branch's pull request to open (CLI default: the working directory)"},
			{Name: "browser", Type: Bool, CLIOnly: true, Description: "Open it on GitHub in the default browser instead of in a tab"},
			notForPages(openThreadArg), notForPages(openFocusArg), notForPages(openPaneArg),
		},
		Rows: []Row{{
			Args: map[string]string{"browser": "true"}, Title: "Open Pull Request in Browser",
			Description: "Open the current branch's pull request on GitHub.",
			When:        func(c Context) bool { return d.GitHub != nil && d.GitHub(c) == nil },
		}},
		Run: d.runPROpen,
	}
}

func (d ViewDeps) runPROpen(ctx context.Context, uctx Context, a Args) (Result, error) {
	if !a.Bool("browser") {
		if !a.Has("number") {
			return Result{}, InvalidArg("number", "needs the pull request's number; on GitHub, --browser opens the branch's")
		}
		// What a page's pr.open gives: the message says where the tab is.
		res, err := d.runPanelPR(ctx, uctx, a)
		if r, ok := res.JSON.(PanelResult); ok {
			res.JSON = pageapi.NavigationResult{Existing: r.Existing, Focused: r.TabFocused}
		}
		return res, err
	}
	if a.Has("pane") || a.Bool("focus") {
		return Result{}, InvalidArg("browser", "--pane and --focus place a tab: --browser opens none")
	}
	if d.Browser == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("pr.open --browser: no browser here"))
	}
	var op *v1.GitOp
	var err error
	if !a.Has("number") {
		wt := a.Path("worktree")
		at := uctx
		at.ActiveWorktreePath = wt
		if d.GitHub == nil {
			return Result{}, fmt.Errorf("pr.open: %w: %s", ErrUnavailable, noGitHub)
		}
		if err := d.GitHub(at); errors.Is(err, ErrUnavailable) {
			return Result{}, fmt.Errorf("pr.open: %w", err)
		} else if err != nil {
			return Result{}, err
		}
		op, err = d.Browser.OpenPullRequest(ctx, wt)
	} else {
		var params map[string]string
		if params, err = d.prParams(ctx, a); err != nil {
			return Result{}, err
		}
		op, err = d.Browser.OpenUrl(ctx, fmt.Sprintf("https://github.com/%s/pull/%s", params["slug"], params["number"]))
	}
	done, err := opResult(op, err)
	if err != nil {
		return Result{}, err
	}
	// GitHub is not in the app: no tab was open, and none took the user's focus.
	return Result{Message: done.Message, JSON: pageapi.NavigationResult{}}, nil
}

// prParams are the tab's params of the pull request that a names: in --repo, or of the thread.
func (d ViewDeps) prParams(ctx context.Context, a Args) (map[string]string, error) {
	slug, err := repoArg(a)
	if err != nil {
		return nil, err
	}
	if slug == "" {
		id := a.String("thread")
		if id == "" {
			return nil, InvalidArg("thread", "needs the thread whose pull request it is (--thread, or run it inside a thread), or --repo")
		}
		th, err := itemThread(ctx, d.Thread, id)
		if err != nil {
			return nil, err
		}
		return d.prCheck(ctx, th, a)
	}
	n, err := prNumber(a)
	if err != nil {
		return nil, err
	}
	return d.readPR(ctx, slug, n)
}

// prDashboardCommand is pr.dashboard.open, the Pull Requests page's tab in the current space.
func (d ViewDeps) prDashboardCommand() Command {
	return Command{
		Name: "pr.dashboard.open",
		Page: &PageAction{Changes: []string{"layout.get"}, Navigation: true},
		// What a page's pr.dashboard.open gives; the message says where the tab is.
		JSON:        reflect.TypeFor[pageapi.NavigationResult](),
		Title:       "Show Pull Requests",
		Description: "Show the Pull Requests page, its tab in the current space: pull requests that need your review, your open ones with what each needs, and recent merges, in every repository.",
		Category:    "View",
		// No default chord (the sidebar's row, the palette and a pane's "+" open it); bindable in
		// settings.
		Args: []ArgSpec{notForPages(pageFocusArg), notForPages(openPaneArg)},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			return asNavigation(uctx, a)(d.showPageTab(ctx, uctx, a, tabPRs, nil))
		},
	}
}
