// Package commandtest provides fakes for the command package's dependencies.
package commandtest

import (
	"cmp"
	"context"
	"sync"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Emitter records intents and reports Delivered (receivers) for each, and OpenWindows
// windows.
type Emitter struct {
	Delivered   int
	OpenWindows int

	mu      sync.Mutex
	intents []*v1.UiIntent
}

var _ command.Emitter = (*Emitter)(nil)

// Emit records intent.
func (e *Emitter) Emit(intent *v1.UiIntent) int {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.intents = append(e.intents, intent)
	return e.Delivered
}

// Windows returns OpenWindows.
func (e *Emitter) Windows() int { return e.OpenWindows }

// Intents returns the recorded intents.
func (e *Emitter) Intents() []*v1.UiIntent {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]*v1.UiIntent(nil), e.intents...)
}

// Terminal is a fake command.TerminalBackend. Err, when set, is returned by every call.
type Terminal struct {
	Calls
	Err error
	// WriteErr, when set, is returned by Write only.
	WriteErr error
	// Created is returned by Create; its Argv, Cwd and Labels are filled from the
	// request.
	Created *v1.Terminal
	// Terminals is what List returns.
	Terminals []*v1.Terminal
}

var _ command.TerminalBackend = (*Terminal)(nil)

// Create records the request and returns Created.
func (t *Terminal) Create(_ context.Context, p command.CreateTerminalParams) (*v1.Terminal, error) {
	t.record(p)
	if t.Err != nil {
		return nil, t.Err
	}
	term := &v1.Terminal{Id: "t1"}
	if t.Created != nil {
		term = proto.CloneOf(t.Created)
	}
	term.Argv, term.Cwd, term.Labels = p.Argv, p.Cwd, p.Labels
	return term, nil
}

// KillTerminal is a call of Terminal.Kill.
type KillTerminal struct {
	ID string
}

// Kill records the request.
func (t *Terminal) Kill(_ context.Context, id string) error {
	t.record(KillTerminal{id})
	return t.Err
}

// RemoveTerminal is a call of Terminal.Remove.
type RemoveTerminal struct {
	ID string
}

// Remove records the request.
func (t *Terminal) Remove(_ context.Context, id string) error {
	t.record(RemoveTerminal{id})
	return t.Err
}

// CloseTerminal is a call of Terminal.Close.
type CloseTerminal struct {
	ID string
}

// Close records the request.
func (t *Terminal) Close(_ context.Context, id string) error {
	t.record(CloseTerminal{id})
	return t.Err
}

// Write records the request. WriteErr, else Err, is returned.
func (t *Terminal) Write(_ context.Context, r *connect.Request[v1.WriteTerminalRequest]) (*connect.Response[v1.WriteTerminalResponse], error) {
	t.record(r.Msg)
	if err := cmp.Or(t.WriteErr, t.Err); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.WriteTerminalResponse{}), nil
}

// ListTerminals is a call of Terminal.List.
type ListTerminals struct{}

// List records the request and returns Terminals.
func (t *Terminal) List(_ context.Context) ([]*v1.Terminal, error) {
	t.record(ListTerminals{})
	if t.Err != nil {
		return nil, t.Err
	}
	return t.Terminals, nil
}

// Output is a fake command.TerminalDeps.AwaitOutput (pass its Await): a shell that has
// printed its prompt (nil), never prints anything (Block), or fails (Err).
type Output struct {
	// Block makes Await wait for its context to end and return its error (the
	// RunWait timeout, or the caller going away).
	Block bool
	// Err is returned by Await when it does not block.
	Err error
	// OnAwait, when set, is called with the id as Await starts (to look at other fakes
	// at that moment).
	OnAwait func(id string)

	mu  sync.Mutex
	ids []string
}

// Await records id, then blocks or returns Err.
func (o *Output) Await(ctx context.Context, id string) error {
	o.mu.Lock()
	o.ids = append(o.ids, id)
	o.mu.Unlock()
	if o.OnAwait != nil {
		o.OnAwait(id)
	}
	if o.Block {
		<-ctx.Done()
		return ctx.Err()
	}
	return o.Err
}

// IDs returns the terminals Await was called for, in order.
func (o *Output) IDs() []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]string(nil), o.ids...)
}

// Project is a fake command.ProjectBackend. Err, when set, is returned by every call. List
// returns Projects. CreateWorktree calls OnCreateWorktree (when set) and then fails with
// CreateWorktreeErr (when set).
type Project struct {
	Calls
	Err               error
	Projects          []*v1.Project
	CreateWorktreeErr error
	OnCreateWorktree  func(command.CreateWorktreeParams)
	// LocatableErr is what Locatable says of every project: nil lets project.locate's folder step open.
	LocatableErr error
	// Left is what Locate answers it left of the worktrees.
	Left []command.LeftWorktree
	// OnCleanup answers CleanupWorktrees (dry runs included); nil answers an empty
	// response for the requested project.
	OnCleanup func(*v1.CleanupWorktreesRequest) (*v1.CleanupWorktreesResponse, error)
	// OnRemoveWorktree, when set, answers RemoveWorktree's error.
	OnRemoveWorktree func(command.RemoveWorktreeParams) error
	// DeletedBranch, when set, is DeleteBranch's answer.
	DeletedBranch *command.DeleteBranchResult
	// RestoreErr, when set, is RestoreBranch's error.
	RestoreErr error
	// BranchWhere is BranchStands' answer for a deleted branch, by its part's id ("work",
	// "origin/work"); one not in it is gone, as the delete left it.
	BranchWhere map[string]undo.Where
	// Lost is LostCommits' answer for a branch; LostErr its error (also for one not in Lost,
	// which without it is 0).
	Lost    map[string]int
	LostErr error
	// LostWait makes LostCommits take that long, or until its context ends.
	LostWait time.Duration
	// Removal is RemovalPlan's answer, its Name the project id when empty; RemovalErr its error.
	Removal    command.ProjectRemoval
	RemovalErr error
	// RemovedWhere is RemovedStands' answer by part id; one not in it is as the removal left it.
	RemovedWhere map[string]undo.Where
	// Restored and Finished are the parts RestoreRemoved and FinishRemoved were called with.
	Restored, Finished []undo.Part
	// RestoreRefused is RestoreRemoved's refusal by part id.
	RestoreRefused map[string]error
	// RemovedParts are what Unregister records its undo with.
	RemovedParts []undo.Part
}

var _ command.ProjectBackend = (*Project)(nil)

// WorktreeDetail records the call and answers a detail with no changed files.
func (f *Project) WorktreeDetail(_ context.Context, projectID, path string) (*v1.WorktreeDetail, error) {
	f.record(&v1.WorktreeDetailRef{ProjectId: projectID, Path: path})
	if f.Err != nil {
		return nil, f.Err
	}
	return &v1.WorktreeDetail{ProjectId: projectID, Path: path}, nil
}

// Register records the request and returns a project named after the path.
func (f *Project) Register(_ context.Context, r *connect.Request[v1.RegisterProjectRequest]) (*connect.Response[v1.RegisterProjectResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	return connect.NewResponse(&v1.RegisterProjectResponse{Project: &v1.Project{Id: "r1", Name: "repo", Path: r.Msg.GetPath()}}), nil
}

// InspectFolder records the request and answers a folder with no repositories in it.
func (f *Project) InspectFolder(_ context.Context, r *connect.Request[v1.InspectFolderRequest]) (*connect.Response[v1.InspectFolderResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	return connect.NewResponse(&v1.InspectFolderResponse{Path: r.Msg.GetPath()}), nil
}

// UnregisterProject is a call of Project.Unregister.
type UnregisterProject struct {
	ID string
}

// Unregister records the request, and the undo of RemovedParts as a removal does.
func (f *Project) Unregister(ctx context.Context, id string) error {
	f.record(UnregisterProject{id})
	if f.Err != nil {
		return f.Err
	}
	if err := undo.RecordPending(ctx, f.RemovedParts...); err != nil {
		return err
	}
	undo.Happened(ctx, f.RemovedParts...)
	return nil
}

// CreateWorktree records the request and echoes it as a worktree.
func (f *Project) CreateWorktree(_ context.Context, p command.CreateWorktreeParams) (*v1.Worktree, error) {
	f.record(p)
	if f.OnCreateWorktree != nil {
		f.OnCreateWorktree(p)
	}
	if err := cmp.Or(f.Err, f.CreateWorktreeErr); err != nil {
		return nil, err
	}
	return &v1.Worktree{
		ProjectId: p.ProjectID, Branch: p.Branch, Path: "/wt/" + p.Branch,
	}, nil
}

// RemoveWorktree records the request.
func (f *Project) RemoveWorktree(_ context.Context, p command.RemoveWorktreeParams) error {
	f.record(p)
	if f.OnRemoveWorktree != nil {
		if err := f.OnRemoveWorktree(p); err != nil {
			return err
		}
	}
	return f.Err
}

// DeleteBranch records the request and answers that the local branch went, and
// origin's when asked, or with DeletedBranch. It records the call's undo, as the project store
// does, for the commits its answer names.
func (f *Project) DeleteBranch(ctx context.Context, p command.DeleteBranchParams) (*command.DeleteBranchResult, error) {
	f.record(p)
	if f.Err != nil {
		return nil, f.Err
	}
	res := &command.DeleteBranchResult{LocalDeleted: true, RemoteDeleted: p.Remote}
	if f.DeletedBranch != nil {
		res = f.DeletedBranch
	}
	var parts []undo.Part
	if res.LocalDeleted && res.LocalCommit != "" {
		parts = append(parts, project.BranchGone{Project: p.ProjectID, Branch: p.Branch, Tip: res.LocalCommit}.Part())
	}
	if res.RemoteDeleted && res.RemoteCommit != "" {
		parts = append(parts, project.BranchGone{Project: p.ProjectID, Branch: p.Branch, Origin: true, Tip: res.RemoteCommit}.Part())
	}
	if err := undo.RecordPending(ctx, parts...); err != nil {
		return nil, err
	}
	undo.Happened(ctx, parts...)
	return res, nil
}

// RestoreBranch records the request and answers that the branch came back where a commit was
// given, or RestoreErr.
func (f *Project) RestoreBranch(_ context.Context, p command.RestoreBranchParams) (*command.RestoreBranchResult, error) {
	f.record(p)
	if err := cmp.Or(f.Err, f.RestoreErr); err != nil {
		return nil, err
	}
	return &command.RestoreBranchResult{Local: p.Commit != "", Remote: p.OriginCommit != ""}, nil
}

// BranchStands answers what BranchWhere has for the deleted branch, by its part's id ("work",
// "origin/work"); one not in it is gone, as the delete left it.
func (f *Project) BranchStands(_ context.Context, b project.BranchGone) (undo.Where, string) {
	if w, ok := f.BranchWhere[b.Part().ID]; ok {
		return w, "changed in the test"
	}
	return undo.AsLeft, ""
}

// LostCommits answers what Lost has for the branch, after LostWait.
func (f *Project) LostCommits(ctx context.Context, _, branch string, _ bool) (int, error) {
	if f.LostWait > 0 {
		select {
		case <-time.After(f.LostWait):
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}
	if f.LostErr != nil {
		return 0, f.LostErr
	}
	return f.Lost[branch], nil
}

// CleanupWorktrees records the request and answers with OnCleanup.
func (f *Project) CleanupWorktrees(_ context.Context, r *connect.Request[v1.CleanupWorktreesRequest]) (*connect.Response[v1.CleanupWorktreesResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	if f.OnCleanup == nil {
		return connect.NewResponse(&v1.CleanupWorktreesResponse{ProjectId: r.Msg.GetProject()}), nil
	}
	res, err := f.OnCleanup(r.Msg)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(res), nil
}

// ListProjects is a call of Project.List.
type ListProjects struct{}

// List records the request and returns copies of Projects.
func (f *Project) List(_ context.Context) ([]*v1.Project, error) {
	f.record(ListProjects{})
	if f.Err != nil {
		return nil, f.Err
	}
	out := make([]*v1.Project, len(f.Projects))
	for i, project := range f.Projects {
		out[i] = proto.CloneOf(project)
	}
	return out, nil
}

// RefreshProject is a call of Project.Refresh.
type RefreshProject struct {
	ID string
}

// Refresh records the request.
func (f *Project) Refresh(_ context.Context, id string) error {
	f.record(RefreshProject{id})
	return f.Err
}

// InitGit is a call of Project.InitGit.
type InitGit struct {
	ID string
}

// InitGit records the request and returns a git project on main with that id.
func (f *Project) InitGit(_ context.Context, id string) (*v1.Project, error) {
	f.record(InitGit{id})
	if f.Err != nil {
		return nil, f.Err
	}
	return &v1.Project{Id: id, Name: "notes", Git: true, DefaultBranch: "main"}, nil
}
