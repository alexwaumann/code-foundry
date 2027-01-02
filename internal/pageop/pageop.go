// Package pageop answers the page operations declared in pluginsdk/pageapi: one file per
// read, named after it, and one per kind of action or navigation. The plugin store decides who
// may call, shares a read between the pages that want the same one, has the user confirm an
// action, and bounds them all; a file here says what the arguments mean, how to read the value
// and what may change it, what the action does, or where the navigation leads.
//
// To add an operation: declare it in pluginsdk/pageapi, write its file here, with an init that
// calls provide, and run `make gen`. The daemon, the page SDK's types, the app's allowlists, the
// SDK of a plugin's backend, the read's own command and the mock's lists follow from those. The mock
// daemon answers a read in gui/frontend/mock/pageReads.ts. Last, move what the read now gives to
// covered in coverage_list_test.go: every rpc, topic and read-only command of the daemon is
// there, with the resource that gives the same or why there is none. So is every field of the
// records that a resource gives one by one. A resource and an action each have an entry in
// internal/daemon/daemontest too, which checks that pages hear of all that an action changes.
//
// A read gives no token, password or key: what it returns is logged, shown and given to models.
//
// An action that the app has a command for is declared on the command (command.PageAction), and
// `make gen` writes its operation and the line with plugin.ByCommand (actions_gen.go here and in
// pluginsdk/pageapi). One whose arguments differ for a page, for a reason, is declared by hand,
// with that line in a file here; any other action is a plugin.Actor. A navigation is a plugin.Navigator, provided by where it leads:
// plugin.ToTab or InWindow. If an operation uses something no provider has yet, add
// that to Deps and to the daemon's pageProviders, whose test fails until it is there.
package pageop

import (
	"context"
	"errors"
	"fmt"
	"reflect"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Deps is what the providers work with. Every field is required. The services answer as
// they answer the app, so a page and the app never disagree.
type Deps struct {
	Bus *bus.Bus
	// Git has the projects' checkouts and what differs in them.
	Git project.CheckoutReader
	// Files reads the files a page may read (preview.PageFiles). Nothing here opens one
	// another way.
	Files *fsx.Reader
	// Links gives a page addresses of those files.
	Links FileLinks
	Gh    GitHub
	// PullRequests has one pull request at a time for who follows it.
	PullRequests PullRequests
	Thread       ThreadReads
	Project      Projects
	Workspace    Workspaces
	// Threads are the threads for what is read often: lists and watches.
	Threads *Threads
	// ReadWorkspaceFolders looks at the instructions and skills in a workspace's folder again,
	// or in all of them for "". The store tells what changed.
	ReadWorkspaceFolders func(ctx context.Context, id string) error
	// ThreadPullRequest is the pull request a thread is about, as pr.get
	// finds it.
	ThreadPullRequest func(ctx context.Context, threadID string) (slug string, number int, ok bool)
	// Checkout is the registered checkout that holds the file at path, which need not be there,
	// its project and the file's path in it. All are empty for a file outside every project.
	Checkout func(path string) (projectID, worktreePath, file string)
	// CheckEdit is an error for a file that may not be edited in its File tab
	// (api.Filesystem.CheckEdit).
	CheckEdit func(ctx context.Context, base, path string) (string, error)
	// Unsaved is the text the user typed in the app's editor and has not saved, of which a page
	// learns only whether a file has it.
	Unsaved *unsaved.Store
	// Finder has the app's searches of the projects' files. They hide nothing by themselves.
	Finder Finder
	// AppSkills is the folder whose .claude every thread's claude loads besides its checkout:
	// the app's skills and the enabled plugins' (paths.Paths.Claude).
	AppSkills string
	Artifacts Artifacts
	Ember     Ember
	Memory    Memory
	Searches  Searches
	Dictation Dictation
	// Desktop opens things in the user's other apps, and knows the editors there are.
	Desktop desktop.Store
	// Actions are the projects' actions and their runs, Terminals the terminals, and Operations
	// what the app does or did with Git.
	Actions   action.Store
	Terminals terminal.Store
	// CleanupHolds is one look at what keeps worktrees from cleanup besides Git: for a path, the
	// id of a thread on it, else of a terminal open in it, or neither. One look serves a list.
	CleanupHolds func() func(path string) (thread, terminal string)
	// CleanupKept is one look at why an undo keeps worktrees from cleanup for a while (an
	// archive's, until it runs out), for a path, or "".
	CleanupKept func() func(path string) string
	// Requests is what threads asked for and the user has to allow.
	Requests Requests
	// Undos are the changes that can still be taken back.
	Undos      Undos
	Operations *operation.Journal

	Settings Settings
	Update   Updater
	// App is the daemon's process and the app's windows.
	App          *AppProcess
	Notification Notifications
	Skill        Skills
	Health       Build
	Themes       UserThemes
	// ThemeReports are the windows' checks of the user's themes.
	ThemeReports *theme.Reports
	// Plugins is the plugin store, which there is only once it has these providers. Nothing
	// calls this before.
	Plugins func() Plugins
	// Commands are the app's commands, the plugins' among them.
	Commands *command.Registry
}

// GitHub is what the app shows of GitHub (api.Gh).
type GitHub interface {
	codefoundryv1connect.GhServiceHandler
	command.PullRequestChecksBackend
	// The GitHub store's reads that are names alone: no RPC of GhService routes to them.
	GetRepoActivity(context.Context, *connect.Request[v1.GetRepoActivityRequest]) (*connect.Response[v1.GetRepoActivityResponse], error)
	GetBranchPullRequests(context.Context, *connect.Request[v1.GetBranchPullRequestsRequest]) (*connect.Response[v1.GetBranchPullRequestsResponse], error)
	GetPullRequestDiff(context.Context, *connect.Request[v1.GetPullRequestDiffRequest]) (*connect.Response[v1.GetPullRequestDiffResponse], error)
	GetPullRequestFile(context.Context, *connect.Request[v1.GetPullRequestFileRequest]) (*connect.Response[v1.GetPullRequestFileResponse], error)
}

// Projects reads the registered projects (api.Project).
type Projects interface {
	codefoundryv1connect.ProjectServiceHandler
	Get(ctx context.Context, id string) (*v1.Project, error)
	List(context.Context) ([]*v1.Project, error)
	// The project's reads that are names alone: no RPC of ProjectService routes to them.
	InspectFolder(context.Context, *connect.Request[v1.InspectFolderRequest]) (*connect.Response[v1.InspectFolderResponse], error)
	CleanupWorktrees(context.Context, *connect.Request[v1.CleanupWorktreesRequest]) (*connect.Response[v1.CleanupWorktreesResponse], error)
	SearchGitHub(context.Context, *connect.Request[v1.SearchGitHubRequest]) (*connect.Response[v1.SearchGitHubResponse], error)
	LookupGitHub(context.Context, *connect.Request[v1.LookupGitHubRequest]) (*connect.Response[v1.LookupGitHubResponse], error)
	ListPublishOwners(context.Context, *connect.Request[v1.ListPublishOwnersRequest]) (*connect.Response[v1.ListPublishOwnersResponse], error)
}

// ThreadReads reads what the thread store has of a thread and Threads has not (api.Thread).
type ThreadReads interface {
	codefoundryv1connect.ThreadServiceHandler
	// The thread's reads that are names alone: no RPC of ThreadService routes to them.
	CheckPlacement(context.Context, *connect.Request[v1.CheckPlacementRequest]) (*connect.Response[v1.CheckPlacementResponse], error)
	Search(context.Context, *connect.Request[v1.SearchThreadsRequest]) (*connect.Response[v1.SearchThreadsResponse], error)
	McpStatus(context.Context, *connect.Request[v1.McpStatusRequest]) (*connect.Response[v1.McpStatusResponse], error)
	BuiltinSlashCommands(context.Context, *connect.Request[v1.BuiltinSlashCommandsRequest]) (*connect.Response[v1.BuiltinSlashCommandsResponse], error)
	ListItems(context.Context, *connect.Request[v1.ListThreadItemsRequest]) (*connect.Response[v1.ListThreadItemsResponse], error)
	ListPrompts(context.Context, *connect.Request[v1.ListPromptsRequest]) (*connect.Response[v1.ListPromptsResponse], error)
	command.ThreadGetter
	command.CheckoutsBackend
	ListSubscriptions(ctx context.Context, subscriberThreadID string) ([]*v1.ThreadSubscription, error)
}

// Workspaces lists the workspaces (api.Workspace).
type Workspaces interface {
	List(context.Context) ([]*v1.Workspace, error)
}

// Settings reads the settings and the backdrops (api.Settings).
type Settings interface {
	Schema(context.Context) *v1.SettingsSchema
	Get(context.Context) (*v1.SettingsSnapshot, error)
	Backdrops(context.Context) ([]pageapi.Backdrop, error)
	ReadBackdrop(ctx context.Context, name string) (data []byte, mimeType string, err error)
}

// Updater is whether there is a newer version (api.Update).
type Updater interface {
	Status() *v1.UpdateStatus
	// Check asks GitHub now; FailedPrecondition when updates are off.
	Check(context.Context) (*v1.UpdateStatus, error)
}

// Skills reads the marketplaces and what is installed of them (api.Skill).
type Skills interface {
	Search(ctx context.Context, q *v1.SkillQuery) (*v1.SkillSearch, error)
	Installed() *v1.InstalledSkills
	Registries() *v1.SkillRegistries
}

// Build is the daemon's build (api.Health).
type Build interface {
	Build() version.Info
	WelcomePage() string
}

// Notifications reads the bell (api.Notification): what is open, and with includeClosed also what
// closed, the newest change first, both as they were at one moment.
type Notifications interface {
	List(includeClosed bool) (open *v1.NotificationSnapshot, closed []*v1.Notification)
}

// PullRequests reads what the GitHub store knows of one pull request and keeps it polled for a
// while. gh.PullRequestUpdated says when to read it again.
type PullRequests interface {
	// PullRequestSummary is the pull request as the lists have it.
	PullRequestSummary(ctx context.Context, slug string, number int) (*v1.PullRequest, error)
	// PullRequestDetail is the detail, whose fields may be of the commit before a push, with the
	// pull request as PullRequestSummary gives it at the same moment. It keeps nothing polled.
	PullRequestDetail(ctx context.Context, slug string, number int) (d *v1.PullRequestDetail, now *v1.PullRequest, err error)
	// PullRequestChecks is Gh.GetPullRequest, which asks GitHub only for what moved.
	PullRequestChecks(ctx context.Context, repoSlug string, number int) (*command.GetPullRequestResult, error)
	// PollLists asks GitHub for the lists now, and returns once it has answered.
	PollLists(ctx context.Context) error
}

var providers []func(Deps) plugin.Provider

// provide registers an operation's provider. A file calls it once from its init.
func provide(p func(Deps) plugin.Provider) { providers = append(providers, p) }

// Providers are all of them, for the plugin store's options. A field of d that is nil or empty
// is an error, since the first page to ask would find out otherwise.
func Providers(d Deps) ([]plugin.Provider, error) {
	for f, v := range reflect.ValueOf(d).Fields() {
		if v.Kind() == reflect.Interface && !v.IsNil() {
			v = v.Elem() // which can be a nil pointer
		}
		switch v.Kind() {
		case reflect.Interface, reflect.Pointer, reflect.Func:
			if v.IsNil() {
				return nil, fmt.Errorf("page operations: Deps.%s is nil", f.Name)
			}
		case reflect.String:
			if v.Len() == 0 {
				return nil, fmt.Errorf("page operations: Deps.%s is empty", f.Name)
			}
		}
	}
	out := make([]plugin.Provider, len(providers))
	for i, p := range providers {
		out[i] = p(d)
	}
	return out, nil
}

// answer is a service's response, or its error with the code a page gets.
func answer[T any](res *connect.Response[T], err error) (*T, error) {
	if err != nil {
		return nil, &pageapi.Error{Code: failure(err), Err: err}
	}
	return res.Msg, nil
}

// refusalCode is the code of a store's refusal err, which a page reads before the store's own
// kinds: the one it says of itself (internal/refuse), not-applicable for one that matches the
// store's ErrFailedPrecondition and says nothing closer, else failed.
func refusalCode(err, failedPrecondition error) pageapi.ErrorCode {
	if c, ok := refuse.Code(err); ok {
		return c
	}
	if failedPrecondition != nil && errors.Is(err, failedPrecondition) {
		return pageapi.NotApplicable
	}
	return pageapi.Failed
}

// failure is what a service's error means to a page.
func failure(err error) pageapi.ErrorCode {
	if errors.Is(err, gh.ErrNotAuthenticated) {
		return pageapi.Unavailable
	}
	return plugin.ServiceErrorCode(err)
}
