// Package pageoptest has what a test of page operations needs.
package pageoptest

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/action/actiontest"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/desktop/desktoptest"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/internal/store/operation/operationtest"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/search"
	"github.com/alexwaumann/code-foundry/internal/store/terminal/terminaltest"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/textsearch"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Deps are enough to make the providers. A test replaces what its operations use: no service
// here answers anything, there is no thread, a page may read every file, and no app opens.
func Deps() pageop.Deps {
	b := bus.New()
	journal := operationtest.NewJournal(b)
	none := func(string) bool { return false }
	return pageop.Deps{
		Bus: b, Git: projecttest.NewGitStatuses(b),
		Files: &fsx.Reader{Refused: none, Sweep: func() func(string) bool { return none }}, Links: &preview.PageLinks{},
		Gh: noGitHub{}, PullRequests: noPullRequests{}, Thread: noThreads{},
		Threads: pageop.NewThreads(threadtest.New(b), pageop.ThreadMessages{}),
		Project: noProjects{}, Workspace: noWorkspaces{},
		ReadWorkspaceFolders: func(context.Context, string) error { return nil },
		ThreadPullRequest:    func(context.Context, string) (string, int, bool) { return "", 0, false },
		Checkout:             func(string) (string, string, string) { return "", "", "" },
		CheckEdit:            func(_ context.Context, _, path string) (string, error) { return path, nil },
		Unsaved:              unsaved.New(b),
		Artifacts:            noArtifacts{},
		Finder:               noFinder{}, AppSkills: "/no/app/skills", Ember: &ember.Store{}, Memory: &memory.Store{}, Searches: &search.Store{}, Dictation: &dictation.Store{},
		Desktop: desktoptest.New(journal), Operations: journal,
		Actions: actiontest.New(b), Terminals: terminaltest.New(b), Requests: &request.Store{}, Undos: noUndos{},
		CleanupHolds: func() func(string) (string, string) { return func(string) (string, string) { return "", "" } },
		CleanupKept:  func() func(string) string { return func(string) string { return "" } },
		Settings:     noSettings{}, Update: noUpdate{},
		Notification: noNotifications{}, Skill: noSkills{},
		Health: noBuild{}, Themes: usertheme.New(usertheme.Options{Dir: "themes", Bus: b}), ThemeReports: theme.NewReports(), App: &pageop.AppProcess{},
		Plugins:  func() pageop.Plugins { return pageop.Plugins{} },
		Commands: command.NewRegistry(),
	}
}

type noGitHub struct {
	codefoundryv1connect.UnimplementedGhServiceHandler
}

func (noGitHub) GetRepoActivity(context.Context, *connect.Request[v1.GetRepoActivityRequest]) (*connect.Response[v1.GetRepoActivityResponse], error) {
	return nil, connect.NewError(connect.CodeUnimplemented, errNone)
}

func (noGitHub) GetBranchPullRequests(context.Context, *connect.Request[v1.GetBranchPullRequestsRequest]) (*connect.Response[v1.GetBranchPullRequestsResponse], error) {
	return nil, connect.NewError(connect.CodeUnimplemented, errNone)
}

func (noGitHub) GetPullRequestDiff(context.Context, *connect.Request[v1.GetPullRequestDiffRequest]) (*connect.Response[v1.GetPullRequestDiffResponse], error) {
	return nil, connect.NewError(connect.CodeUnimplemented, errNone)
}

func (noGitHub) GetPullRequestFile(context.Context, *connect.Request[v1.GetPullRequestFileRequest]) (*connect.Response[v1.GetPullRequestFileResponse], error) {
	return nil, connect.NewError(connect.CodeUnimplemented, errNone)
}

func (noGitHub) GetPullRequest(context.Context, string, int) (*command.GetPullRequestResult, error) {
	return nil, errors.New("no pull request")
}

type noProjects struct {
	codefoundryv1connect.UnimplementedProjectServiceHandler
}

func (noProjects) Get(context.Context, string) (*v1.Project, error) {
	return nil, errors.New("no project")
}

func (noProjects) List(context.Context) ([]*v1.Project, error) {
	return nil, errors.New("no projects")
}

func (noProjects) InspectFolder(context.Context, *connect.Request[v1.InspectFolderRequest]) (*connect.Response[v1.InspectFolderResponse], error) {
	return nil, errNone
}

func (noProjects) CleanupWorktrees(context.Context, *connect.Request[v1.CleanupWorktreesRequest]) (*connect.Response[v1.CleanupWorktreesResponse], error) {
	return nil, errNone
}

func (noProjects) SearchGitHub(context.Context, *connect.Request[v1.SearchGitHubRequest]) (*connect.Response[v1.SearchGitHubResponse], error) {
	return nil, errNone
}

func (noProjects) LookupGitHub(context.Context, *connect.Request[v1.LookupGitHubRequest]) (*connect.Response[v1.LookupGitHubResponse], error) {
	return nil, errNone
}

func (noProjects) ListPublishOwners(context.Context, *connect.Request[v1.ListPublishOwnersRequest]) (*connect.Response[v1.ListPublishOwnersResponse], error) {
	return nil, errNone
}

type noThreads struct {
	codefoundryv1connect.UnimplementedThreadServiceHandler
}

func (noThreads) Get(context.Context, string, bool) (*v1.Thread, error) {
	return nil, errors.New("no thread")
}

func (noThreads) Checkouts(context.Context, string, string) (*command.ThreadCheckoutsResult, error) {
	return nil, errors.New("no thread")
}

func (noThreads) ListSubscriptions(context.Context, string) ([]*v1.ThreadSubscription, error) {
	return nil, errors.New("no threads")
}

func (noThreads) CheckPlacement(context.Context, *connect.Request[v1.CheckPlacementRequest]) (*connect.Response[v1.CheckPlacementResponse], error) {
	return nil, errNone
}

func (noThreads) Search(context.Context, *connect.Request[v1.SearchThreadsRequest]) (*connect.Response[v1.SearchThreadsResponse], error) {
	return nil, errNone
}

func (noThreads) McpStatus(context.Context, *connect.Request[v1.McpStatusRequest]) (*connect.Response[v1.McpStatusResponse], error) {
	return nil, errNone
}

func (noThreads) BuiltinSlashCommands(context.Context, *connect.Request[v1.BuiltinSlashCommandsRequest]) (*connect.Response[v1.BuiltinSlashCommandsResponse], error) {
	return nil, errNone
}

// ReadAttachment has none, as the thread store says of a path that is no attachment.
func (noThreads) ReadAttachment(context.Context, *connect.Request[v1.ReadAttachmentRequest]) (*connect.Response[v1.ReadAttachmentResponse], error) {
	return nil, connect.NewError(connect.CodeNotFound, errors.New("no attachment"))
}

type noWorkspaces struct{}

func (noWorkspaces) List(context.Context) ([]*v1.Workspace, error) {
	return nil, errors.New("no workspaces")
}

// errNone is what a dependency that is not there says, as a service that is not served would.
var errNone = connect.NewError(connect.CodeUnimplemented, errors.New("not served here"))

type noSettings struct{}

func (noSettings) Schema(context.Context) *v1.SettingsSchema { return &v1.SettingsSchema{} }

func (noSettings) Get(context.Context) (*v1.SettingsSnapshot, error) {
	return nil, errors.New("no settings")
}

func (noSettings) Backdrops(context.Context) ([]pageapi.Backdrop, error) { return nil, errNone }

func (noSettings) ReadBackdrop(context.Context, string) ([]byte, string, error) {
	return nil, "", errNone
}

type noUpdate struct{}

func (noUpdate) Status() *v1.UpdateStatus { return &v1.UpdateStatus{} }

func (noUpdate) Check(context.Context) (*v1.UpdateStatus, error) { return nil, errNone }

type noSkills struct{}

func (noSkills) Search(context.Context, *v1.SkillQuery) (*v1.SkillSearch, error) {
	return nil, errNone
}

func (noSkills) Installed() *v1.InstalledSkills { return &v1.InstalledSkills{} }

func (noSkills) Registries() *v1.SkillRegistries { return &v1.SkillRegistries{} }

type noBuild struct{}

func (noBuild) Build() version.Info { return version.Info{} }

func (noBuild) WelcomePage() string { return "" }

type noNotifications struct{}

func (noNotifications) List(bool) (*v1.NotificationSnapshot, []*v1.Notification) { return nil, nil }

type noPullRequests struct{}

func (noPullRequests) PullRequestSummary(context.Context, string, int) (*v1.PullRequest, error) {
	return nil, errors.New("no pull request")
}

func (noPullRequests) PullRequestDetail(context.Context, string, int) (*v1.PullRequestDetail, *v1.PullRequest, error) {
	return nil, nil, errors.New("no pull request")
}

func (noPullRequests) PullRequestChecks(ctx context.Context, repoSlug string, number int) (*command.GetPullRequestResult, error) {
	return nil, errors.New("no pull request")
}

func (noPullRequests) PollLists(context.Context) error { return errors.New("no GitHub") }

type noArtifacts struct{}

func (noArtifacts) Snapshot() *artifact.Snapshot                                  { return &artifact.Snapshot{} }
func (noArtifacts) KeptFrom(*artifact.Artifact, artifact.Who) bool                { return false }
func (noArtifacts) Shown(a *artifact.Artifact, _ artifact.Who) *artifact.Artifact { return a }
func (noArtifacts) Resident(string) bool                                          { return false }

type noFinder struct{}

func (noFinder) Source(string, string) (fsx.Source, error) {
	return fsx.Source{}, errors.New("no checkout")
}
func (noFinder) Index() *fsx.FileIndex      { return fsx.NewFileIndex(nil) }
func (noFinder) Text() *textsearch.Searcher { return nil }

func (noThreads) ListItems(context.Context, *connect.Request[v1.ListThreadItemsRequest]) (*connect.Response[v1.ListThreadItemsResponse], error) {
	return nil, errNone
}

func (noThreads) ListPrompts(context.Context, *connect.Request[v1.ListPromptsRequest]) (*connect.Response[v1.ListPromptsResponse], error) {
	return nil, errNone
}

// noUndos has no change to take back.
type noUndos struct{}

func (noUndos) List(context.Context, string) ([]undo.Undo, error) { return nil, nil }
