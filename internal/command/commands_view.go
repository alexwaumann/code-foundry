package command

import (
	"context"
	"errors"
	"reflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ViewBack is the ShowView name that goes back to what had the focus before (a tab, a pane,
// a space) in the window's focus history. It is an action on per-window GUI state, not a
// page: a window at the start of its history ignores it.
const ViewBack = "back"

// ViewForward is the ShowView name that selects the thread or page after the current one
// in the window's selection history, after ViewBack went back. An action like ViewBack; a
// window at the end of its history ignores it.
const ViewForward = "forward"

// ViewDeps are RegisterView's dependencies.
type ViewDeps struct {
	Emitter Emitter
	// Thread reads threads for the thread-scoped panel verbs (commands_view_thread.go).
	// Nil: they check nothing.
	Thread ThreadGetter
	// Viewed reports whether a window shows a thread now (PresenceDeps.Viewed): a page
	// verb from the CLI in a thread no window shows refuses without --focus. Nil: page
	// verbs never refuse.
	Viewed func(threadID string) bool
	// Files backs file.open's check (FilesystemService.ReadFile).
	Files FileReader
	// FileEdits backs file.open --edit's check (Filesystem.CheckEdit).
	FileEdits FileEditChecker
	// Diffs backs diff.open's check (api.Project.CompareWorktree).
	Diffs WorktreeComparer
	// Checkouts has a thread's checkouts, where file.goto's picker takes the file that the user
	// picked. Nil: that pick fails with Unimplemented.
	Checkouts CheckoutsBackend
	// Projects finds a thread's project's GitHub repository for pr.open
	// (internal/api's Project).
	Projects ProjectLister
	// PullRequests backs pr.open's check (internal/api's Gh).
	PullRequests PullRequestChecksBackend
	// PullRequestRecords has the repository and title of the pull request that pr.goto's picker
	// answers with (internal/api's Gh). Nil: it answers with an empty title.
	PullRequestRecords PullRequestRecords
	// Browser opens a pull request on GitHub for pr.open --browser (internal/api's GitOps). Nil:
	// that refuses.
	Browser PullRequestBrowser
	// GitHub is why the context's worktree has no pull request on GitHub to open, nil when it
	// may: pr.open --browser without a number, and whether its row is offered
	// (GitOpsDeps.GitHubCheck). Nil: never.
	GitHub func(Context) error
	// Attach backs artifact.attach and thread.visual.add, Artifacts these, artifact.open and page.open
	// (artifacts.go). Nil: they fail with Unimplemented.
	Attach    ArtifactAttacher
	Artifacts ArtifactBackend
	// Settings lists the settings pages settings.open --page takes (the settings schema).
	// Nil: only the GUI's own pages (SettingsGUIPages).
	Settings SettingsSchemaReader
	// Workspaces resolves project.open --workspace (an id or a name) to its id. Nil: the
	// value goes to the GUI as given.
	Workspaces WorkspaceLister
	// Layout is the shell window's layout: the item verbs, pr.dashboard.open and
	// project.open open their tabs in it, and thread.diff moves between a thread and
	// its diff (commands_view_open.go). Nil: those verbs refuse (there is nowhere to open a tab).
	Layout layoutstore.Store
	// PageShown records a thread as the owner of a page that page.open or artifact.open showed;
	// artifact.attach's AttachArtifact records its own. Nil: not recorded.
	PageShown func(ctx context.Context, threadID, path string)
	// TakesSelfContained says whether the page at an absolute path may be a self-contained one: one
	// from before new ones were refused. An error is a path that is no page. Nil: every page may.
	TakesSelfContained func(ctx context.Context, path string) (bool, error)
	// PageInBrowser opens the page at an absolute path in the user's browser, on the page's own
	// origin on the pages listener (as FilesystemService.PreviewFile grants it), and says the
	// URL. Nil: page.open --browser fails with Unimplemented.
	PageInBrowser func(ctx context.Context, path string) (url string, err error)
	// PagesRoot is the artifacts folder, where the threads' folders are (paths.Artifacts):
	// page.open takes a page there even when it is outside home (a CODE_FOUNDRY_HOME
	// beside the user's, as the page store does), also by the link with its old name, which
	// leads there. Empty: home only.
	PagesRoot string
}

// noFileEdits is FileEdits when nothing backs it.
type noFileEdits struct{}

func (noFileEdits) CheckEdit(context.Context, string, string) (string, error) {
	return "", connect.NewError(connect.CodeUnimplemented, errors.New("no file checks here"))
}

// noDiffs is Diffs when nothing backs it.
type noDiffs struct{}

func (noDiffs) CompareWorktree(context.Context, *connect.Request[v1.CompareWorktreeRequest]) (*connect.Response[v1.CompareWorktreeResponse], error) {
	return nil, connect.NewError(connect.CodeUnimplemented, errors.New("no comparisons here"))
}

// noProjects is Projects when nothing backs it.
type noProjects struct{}

func (noProjects) List(context.Context) ([]*v1.Project, error) {
	return nil, connect.NewError(connect.CodeUnimplemented, errors.New("no projects here"))
}

// noPullRequests is PullRequests when nothing backs it.
type noPullRequests struct{}

func (noPullRequests) GetPullRequest(context.Context, string, int) (*GetPullRequestResult, error) {
	return nil, connect.NewError(connect.CodeUnimplemented, errors.New("no pull requests here"))
}

// pageFocusArg is the page verbs' --focus.
var pageFocusArg = ArgSpec{Name: "focus", Type: Bool,
	Description: "Show it even when no window shows the thread this runs in: every window moves there; only when the user asked to be taken there"}

// showPage runs a page verb whose page is a sheet over every window (settings, help):
// ShowView name in every window. Every window moves to the page, so a call from a thread's
// CLI (CallerThreadID set) is refused while no window shows that thread, unless --focus says
// the user asked: a model must not take the user's windows from what they are doing. The
// app's own palette and keys, and the CLI outside a thread, are unchanged. With no window
// open there is nothing to take over: it says so.
func (d ViewDeps) showPage(uctx Context, a Args, name string, params map[string]string) (Result, error) {
	if err := d.refuseSheet(uctx, a); err != nil {
		return Result{}, err
	}
	return EmitTo(d.Emitter, showViewIntent(name, params)).CLIResult(uctx), nil
}

// refuseSheet is refusePage for a page that every window moves to (settings.open, help.open),
// and from a page or a plugin without --focus too: it takes over every window, so a page gives
// it only just after a click in it (plugin.MovesFocus).
func (d ViewDeps) refuseSheet(uctx Context, a Args) error {
	if (uctx.Origin == OriginPage || uctx.Origin == OriginPlugin) && !a.Bool("focus") {
		return connect.NewError(connect.CodeFailedPrecondition, errors.New("it takes over every window: a page shows it only just after a click in it"))
	}
	return d.refusePage(uctx, a)
}

// refusePage is a page verb's refusal from a thread's CLI while no window shows that thread.
func (d ViewDeps) refusePage(uctx Context, a Args) error {
	fromThread := uctx.ActiveView == "" && uctx.CallerThreadID != ""
	if fromThread && !a.Bool("focus") && d.Viewed != nil && d.Emitter.Windows() > 0 && !d.Viewed(uctx.CallerThreadID) {
		return connect.NewError(connect.CodeFailedPrecondition, errNotViewed)
	}
	return nil
}

// RegisterView registers the View category's verbs:
//
//   - the pages: settings.open and help.open, which move every window (UiIntent.ShowView,
//     showPage), and usage.open, pr.dashboard.open and project.open, a tab of the layout
//     (showPageTab);
//   - actions on each window's state (ShowView): view.back and view.forward;
//   - the item verbs (commands_view_items.go): file.open, diff.open and
//     pr.open (commands_pr_open.go), each a tab of the layout (commands_view_open.go) (mcp.open lives
//     with its domain);
//   - artifact.attach (commands_artifact_attach.go), which adds an artifact's card to a
//     thread's conversation, artifact.open (commands_artifact_open.go) and page.open
//     (commands_page_open.go), which show one in a tab, and file.open --images
//     (commands_view_panel_gallery.go), which shows a set of images there;
//   - thread.diff (commands_view_open.go), the key between a thread and its diff;
//   - composer.history (commands_view_composer.go), the Previous prompts picker, and
//     composer.stage (commands_composer_stage.go), text in a thread's composer;
//   - thread.info (commands_thread_info.go), the thread info card's toggle;
//   - thread.goto (commands_view_thread_goto.go); thread.next registers itself
//     (commands_view_thread_next.go, RegisterThreadNext);
//   - file.goto (commands_view_file_find.go), the file finder over the thread on screen, also
//     in its Text mode (--text). cmd+S is file.write's (commands_file_write.go).
//
// Links open through url.open (RegisterGitOps).
func RegisterView(r *Registry, d ViewDeps) error {
	if d.Files == nil {
		d.Files = codefoundryv1connect.UnimplementedFilesystemServiceHandler{}
	}
	if d.FileEdits == nil {
		d.FileEdits = noFileEdits{}
	}
	if d.Diffs == nil {
		d.Diffs = noDiffs{}
	}
	if d.Projects == nil {
		d.Projects = noProjects{}
	}
	if d.PullRequests == nil {
		d.PullRequests = noPullRequests{}
	}
	if d.Attach == nil {
		d.Attach = noArtifacts{}
	}
	if d.Artifacts == nil {
		d.Artifacts = noArtifacts{}
	}
	show := func(name string) func(context.Context, Context, Args) (Result, error) {
		return func(_ context.Context, uctx Context, _ Args) (Result, error) {
			return EmitTo(d.Emitter, showViewIntent(name, nil)).CLIResult(uctx), nil
		}
	}
	cmds := []Command{
		{
			Name:  "usage.open",
			Page:  &PageAction{Changes: []string{"layout.get"}, Navigation: true},
			JSON:  reflect.TypeFor[pageapi.NavigationResult](),
			Title: "Usage",
			Description: "Show the Usage page, its tab in the current space: the tokens used and what they cost, per day and per model, over " +
				"every thread; usage.get has the numbers.",
			Category: "View",
			// No default chord; bindable in settings. The CLI's report is usage.get.
			Args: usageOpenArgs(),
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				// The page operation's result (pageapi.UsageOpen), as thread.open's.
				return asNavigation(uctx, a)(d.showPageTab(ctx, uctx, a, tabUsage, nil))
			},
		},
		d.prDashboardCommand(),
		d.prOpenCommand(),
		d.projectsCommand(),
		d.settingsCommand(),
		{
			Name:        "help.open",
			JSON:        emitJSON,
			Page:        &PageAction{},
			Title:       "Keyboard Shortcuts and Help",
			Description: "Show how the app works, or its keyboard shortcuts, in every app window.",
			Category:    "View",
			Keybindings: []string{"cmd+/"},
			Args: []ArgSpec{
				{Name: "page", Type: Enum, Enum: []string{"guide", "shortcuts"}, Positional: true, Description: "The page to open it on (default: the guide)"},
				navFocus(pageFocusArg),
			},
			Rows: []Row{{
				// The command itself is the palette's row.
				Args: map[string]string{"page": "shortcuts"}, Title: "Keyboard Shortcuts", NoPalette: true,
				Description: "Show the keyboard shortcuts in every app window.",
			}},
			Run: func(_ context.Context, uctx Context, a Args) (Result, error) {
				var params map[string]string
				if p := a.String("page"); p != "" {
					params = map[string]string{"page": p}
				}
				return d.showPage(uctx, a, ViewHelp, params)
			},
		},
		{
			Name:        "view.back",
			Internal:    ForWindow,
			JSON:        emitJSON,
			Title:       "Back",
			Description: "Go back to what was focused before: a tab, a pane, a space.",
			Category:    "View",
			Keybindings: []string{"cmd+["},
			Run:         show(ViewBack),
		},
		{
			Name:        "view.forward",
			Internal:    ForWindow,
			JSON:        emitJSON,
			Title:       "Forward",
			Description: "Go forward again to what was focused before going back.",
			Category:    "View",
			Keybindings: []string{"cmd+]"},
			Run:         show(ViewForward),
		},
	}
	cmds = append(append(cmds, d.itemCommands()...), d.pageOpenCommand(), d.artifactOpenCommand())
	cmds = append(cmds, d.threadDiffCommand(), d.attachCommand(), d.visualCommand(), d.composerHistoryCommand(), d.paneFullscreenCommand(), d.fileGotoCommand(), d.threadGotoCommand(), d.prGotoCommand())
	return r.RegisterAll(append(append(append(append(cmds, d.threadFindCommands()...), d.findCommand()), d.pageFindCommands()...), d.prPickCommands()...)...)
}

// SettingsSchemaReader is the settings schema: settings.open --page takes the pages it lists.
type SettingsSchemaReader interface {
	Schema(context.Context) *v1.SettingsSchema
}

// usageOpenArgs are usage.open's: a place, and the --focus of a page, which a thread that no
// window shows needs to take the user there (refusePage). A page names no pane: it gives
// --focus alone.
func usageOpenArgs() []ArgSpec {
	args := placeArgs()
	for i := range args {
		if args[i].Name == pageFocusArg.Name {
			args[i] = navFocus(pageFocusArg)
		} else {
			args[i] = notForPages(args[i])
		}
	}
	return args
}

// asNavigation gives a page tab's result as a page's navigation has it (pageapi.NavigationResult),
// and the tab it shows to the window that asked.
func asNavigation(uctx Context, a Args) func(Result, error) (Result, error) {
	return func(res Result, err error) (Result, error) {
		if tab, ok := res.JSON.(PageTabResult); ok {
			res = navigated(res, tab.Existing, wantsFocus(uctx, a), tab.Tab, tab.rev)
			res.panel = &PanelResult{Windows: tab.Windows, Tab: tab.Tab, Pane: tab.Pane, Space: tab.Space, Existing: tab.Existing}
		}
		return res, err
	}
}
