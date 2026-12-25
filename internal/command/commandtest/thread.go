package commandtest

import (
	"context"
	"slices"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// Thread is a fake command.ThreadBackend. Err, when set, is returned by every call.
// Threads returned by Create/Fork/Rename echo the request; Get returns
// Current (default: a CONNECTED thread with the requested id). List returns Current
// and Others (Cascade with archive_cascade_of).
type Thread struct {
	// The rest of the conversation (ListItems, Respond, Wait, ...) is a test's own to give: a
	// call of what neither has is a nil dereference.
	command.ThreadBackend
	Calls
	Err     error
	Current *v1.Thread
	// Others are listed after Current.
	Others []*v1.Thread
	// RetiredUsage is List's retired usage ledger.
	RetiredUsage []*v1.UsageBucket
	// Removed are List's removed threads, answered with include_removed.
	Removed []*v1.RemovedThread
	// Fired and Existed are Subscribe's answer flags; Subscriptions is what
	// ListSubscriptions returns and Unsubscribe removes from (thread_subscriptions.go).
	Fired, Existed bool
	Subscriptions  []*v1.ThreadSubscription
	// SubscribeWarnings are Subscribe's warnings.
	SubscribeWarnings []string
	// Events is SnoozeEvents' answer (nil: an empty one).
	Events *v1.SnoozeEventsResponse
	// SubscribeErr is Subscribe's error (after the call is recorded); SubscribeErrAfter
	// its error for a request with after_ordinal only.
	SubscribeErr, SubscribeErrAfter error
	// UnsubscribeErrs are Unsubscribe's errors by subscription id (after the call is
	// recorded): a removal that fails after the id was listed.
	UnsubscribeErrs map[string]error
	// Reused is Create's answer flag (a repeated request_id); Hints its collision hints.
	Reused bool
	Hints  []string
	// CheckoutsResp is Checkouts' answer (nil: an empty one for the requested thread).
	CheckoutsResp *command.ThreadCheckoutsResult
	// Attached is what AttachArtifact was asked, Visuals ShowVisual (thread_artifact.go). CardShown,
	// CardEarlier and TakenOff are the first one's answer.
	Attached    []command.AttachArtifactParams
	Visuals     [][3]string
	CardShown   bool
	CardEarlier string
	TakenOff    bool
	// PassUpAsk makes PassUp answer that the question was a thread ask.
	PassUpAsk bool
	// PassUpPermission makes PassUp answer that it was a permission prompt.
	PassUpPermission bool
	// AskRepeated makes Ask answer that the question was just asked.
	AskRepeated bool
	// FailIDs are the thread ids Remove and Archive fail for, with these errors (the
	// call is recorded first).
	FailIDs map[string]error
	// Deferred makes Archive answer deferred, the thread as it is, for a thread asking it
	// of itself (by_thread_id is its id). A snooze is never deferred.
	Deferred bool
	// Cascade is List's answer to a filter with archive_cascade_of, by that id (none
	// when absent): the hidden threads archiving it takes along.
	Cascade map[string][]*v1.Thread
	// MoveErr, when set, is Move's error for a request (after it is recorded).
	MoveErr func(command.MoveThreadParams) error
	// StopWaitingErr is StopWaiting's error, after the call is recorded.
	StopWaitingErr error
	// SentOrdinal is the ordinal of the item Send answers with (the message's item
	// "i-sent").
	SentOrdinal int64
	// Placement, when set, gives Create's made_worktree, made_branch, existing_worktree, shared_with
	// and worktree_mode_dropped (else made_worktree and made_branch are new_worktree's presence).
	Placement *command.CreateThreadResult
	// Owners is PullRequestOwner's answer by thread id (absent: the thread itself).
	Owners map[string]string
	// GetErrs and SendErrs are Get's and Send's errors by thread id (after the call is
	// recorded).
	GetErrs, SendErrs map[string]error
	// LinkErr is LinkPullRequest's error (after the call is recorded).
	LinkErr error
}

var _ command.ThreadBackend = (*Thread)(nil)

func (s *Thread) do(m any) error {
	s.record(m)
	return s.Err
}

// Create echoes the request as a STARTING thread "s1". With new_worktree the thread
// is in /worktrees/s1 with created_worktree and base_ref set. workspace_id is echoed;
// with new_workspace the thread belongs to "w-new" and runs in /worktrees/<project>
// (project_id, else the first project). With no_project it runs in /home.
// StageAttachment answers with a path under /staged for the file's own.
func (s *Thread) StageAttachment(_ context.Context, r *connect.Request[v1.StageAttachmentRequest]) (*connect.Response[v1.StageAttachmentResponse], error) {
	return connect.NewResponse(&v1.StageAttachmentResponse{Path: "/staged" + r.Msg.GetPath()}), s.Err
}

func (s *Thread) Create(_ context.Context, params command.CreateThreadParams) (*command.CreateThreadResult, error) {
	if err := s.do(params); err != nil {
		return nil, err
	}
	out := &v1.Thread{
		Id: "s1", ProjectId: params.ProjectID, WorktreePath: params.WorktreePath, Model: params.Model, Effort: params.Effort,
		Name: params.Name, State: v1.ThreadState_THREAD_STATE_STARTING, PermissionMode: params.PermissionMode,
		WorkspaceId: params.WorkspaceID, CreatedBy: params.CreatedBy, Brief: params.Brief, Labels: params.Labels,
		BudgetUsd: params.BudgetUSD,
	}
	if nw := params.NewWorktree; nw != nil {
		out.WorktreePath, out.CreatedWorktree, out.BaseRef, out.Branch = "/worktrees/s1", true, nw.GetBaseRef(), nw.GetBranch()
	}
	if params.NoProject {
		out.WorktreePath = "/home"
	}
	ids := slices.Clone(params.ProjectIDs)
	if out.ProjectId != "" {
		ids = append(ids, out.ProjectId)
	}
	slices.Sort(ids)
	out.ProjectIds = slices.Compact(ids)
	res := &command.CreateThreadResult{Thread: out, Reused: s.Reused, Hints: s.Hints, MadeWorktree: params.NewWorktree != nil, MadeBranch: params.NewWorktree != nil}
	if p := s.Placement; p != nil {
		res.MadeWorktree, res.MadeBranch, res.ExistingWorktree, res.SharedWith = p.MadeWorktree, p.MadeBranch, p.ExistingWorktree, p.SharedWith
		res.WorktreeModeDropped = p.WorktreeModeDropped
	}
	return res, nil
}

// ListPrompts records the request and returns no prompts.
func (s *Thread) ListPrompts(_ context.Context, r *connect.Request[v1.ListPromptsRequest]) (*connect.Response[v1.ListPromptsResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.ListPromptsResponse{}), nil
}

// Search records the request and returns no results.
func (s *Thread) Search(_ context.Context, r *connect.Request[v1.SearchThreadsRequest]) (*connect.Response[v1.SearchThreadsResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.SearchThreadsResponse{}), nil
}

// ThreadCheckouts is a call of Thread.Checkouts.
type ThreadCheckouts struct {
	ID, Cwd string
}

// Checkouts returns CheckoutsResp (an empty answer for the requested thread when nil).
func (s *Thread) Checkouts(_ context.Context, id, cwd string) (*command.ThreadCheckoutsResult, error) {
	if err := s.do(ThreadCheckouts{id, cwd}); err != nil {
		return nil, err
	}
	if s.CheckoutsResp != nil {
		return s.CheckoutsResp, nil
	}
	return &command.ThreadCheckoutsResult{Thread: &v1.Thread{Id: id}}, nil
}

// ForkThread is a call of Thread.Fork.
type ForkThread struct {
	ID, Name, At string
}

// Fork returns thread "s2" with ParentId set.
func (s *Thread) Fork(_ context.Context, id, name, at, _ string) (*v1.Thread, error) {
	if err := s.do(ForkThread{id, name, at}); err != nil {
		return nil, err
	}
	return &v1.Thread{Id: "s2", ParentId: id, Name: name}, nil
}

// List returns Current, if set, then Others; created_by "user" leaves out the threads a
// thread created, as the thread store does. Other filters are not applied.
func (s *Thread) List(_ context.Context, r *connect.Request[v1.ListThreadsRequest]) (*connect.Response[v1.ListThreadsResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	f := r.Msg.GetFilter()
	if id := f.GetArchiveCascadeOf(); id != "" {
		return connect.NewResponse(&v1.ListThreadsResponse{Threads: s.Cascade[id]}), nil
	}
	var out []*v1.Thread
	if s.Current != nil {
		out = append(out, s.Current)
	}
	for _, t := range s.Others {
		if f.GetCreatedBy() != "user" || t.GetCreatedBy() == "" {
			out = append(out, t)
		}
	}
	res := &v1.ListThreadsResponse{Threads: out, RetiredUsage: s.RetiredUsage}
	if r.Msg.GetFilter().GetIncludeRemoved() {
		res.Removed = s.Removed
	}
	return connect.NewResponse(res), nil
}

// Send records the request and answers with the message's item.
func (s *Thread) Send(_ context.Context, p command.SendThreadMessageParams) (*v1.ThreadItem, error) {
	if err := s.do(p); err != nil {
		return nil, err
	}
	if err := s.SendErrs[p.ThreadID]; err != nil {
		return nil, err
	}
	return &v1.ThreadItem{Id: "i-sent", Ordinal: s.SentOrdinal}, nil
}

// GetThread is a call of Thread.Get.
type GetThread struct {
	ID         string
	WithDetail bool
}

// Get returns the thread in Others with the requested id, if any; else Current with
// that id.
func (s *Thread) Get(_ context.Context, id string, withDetail bool) (*v1.Thread, error) {
	if err := s.do(GetThread{id, withDetail}); err != nil {
		return nil, err
	}
	if err := s.GetErrs[id]; err != nil {
		return nil, err
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED}
	if i := slices.IndexFunc(s.Others, func(o *v1.Thread) bool { return o.GetId() == id }); i >= 0 {
		cur = proto.CloneOf(s.Others[i])
	} else if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = id
	return cur, nil
}

// RenameThread is a call of Thread.Rename.
type RenameThread struct {
	ID, Name string
}

// Rename echoes the new name.
func (s *Thread) Rename(_ context.Context, id, name string) (*v1.Thread, error) {
	if err := s.do(RenameThread{id, name}); err != nil {
		return nil, err
	}
	return &v1.Thread{Id: id, Name: name}, nil
}

// RegenerateName is a call of Thread.RegenerateName.
type RegenerateName struct {
	ID string
}

// RegenerateName records the request and answers with the thread named
// RegeneratedName, as the utility model would.
func (s *Thread) RegenerateName(_ context.Context, id string) (*v1.Thread, error) {
	if err := s.do(RegenerateName{id}); err != nil {
		return nil, err
	}
	return &v1.Thread{Id: id, Name: RegeneratedName, AutoNamed: true}, nil
}

// RegeneratedName is the name the fake's RegenerateName answers with.
const RegeneratedName = "Regenerated name"

// RemoveThread is a call of Thread.Remove.
type RemoveThread struct {
	ID string
}

// Remove records the request; it fails for an id in FailIDs.
func (s *Thread) Remove(_ context.Context, id string) error {
	if err := s.do(RemoveThread{id}); err != nil {
		return err
	}
	return s.FailIDs[id]
}

// PinThread is a call of Thread.Pin.
type PinThread struct {
	ID         string
	Pinned     bool
	ByThreadID string
}

// Pin returns Current (default: a CONNECTED thread) with the requested id and pin.
func (s *Thread) Pin(_ context.Context, id string, pinned bool, byThreadID string) (*v1.Thread, error) {
	if err := s.do(PinThread{id, pinned, byThreadID}); err != nil {
		return nil, err
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id, cur.Pinned = id, pinned
	return cur, nil
}

// ArchiveThread is a call of Thread.Archive.
type ArchiveThread struct {
	ID         string
	Archived   bool
	ByThreadID string
}

// Archive returns Current (default: a CONNECTED thread) with the requested id:
// archiving disconnects and unpins it and sets archived_at (kept when already set);
// unarchiving clears archived_at. It fails for an id in FailIDs.
func (s *Thread) Archive(_ context.Context, id string, archived bool, byThreadID string) (*command.ArchiveThreadResult, error) {
	if err := s.do(ArchiveThread{id, archived, byThreadID}); err != nil {
		return nil, err
	}
	if err := s.FailIDs[id]; err != nil {
		return nil, err
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = id
	if s.Deferred && archived && byThreadID == cur.Id {
		return &command.ArchiveThreadResult{Thread: cur, Deferred: true}, nil
	}
	if !archived {
		cur.ArchivedAt = nil
	} else {
		cur.State, cur.Pinned = v1.ThreadState_THREAD_STATE_DISCONNECTED, false
		if cur.ArchivedAt == nil {
			cur.ArchivedAt = timestamppb.New(time.UnixMilli(1))
		}
	}
	return &command.ArchiveThreadResult{Thread: cur}, nil
}

// Snooze returns Current (default: a CONNECTED thread) with the requested id:
// snoozing unarchives it and sets snoozed_until to the request's until, or saved_at with
// save, its state and pin left as they are; neither clears both.
func (s *Thread) Snooze(_ context.Context, p command.SnoozeThreadParams) (*command.SnoozeThreadResult, error) {
	if err := s.do(p); err != nil {
		return nil, err
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = p.ID
	cur.SnoozedUntil, cur.SavedAt, cur.SnoozeEvent = nil, nil, nil
	if !p.Until.IsZero() {
		cur.SnoozedUntil = timestamppb.New(p.Until)
	}
	if p.Save {
		cur.SavedAt = timestamppb.New(time.UnixMilli(1))
	}
	if ev := p.Event; ev != nil {
		cur.SavedAt = timestamppb.New(time.UnixMilli(1))
		cur.SnoozeEvent = &v1.ThreadSnoozeEvent{Kind: "pull_request", Target: ev.GetPullRequest(), Condition: ev.GetCondition(),
			WaitingFor: ev.GetCondition() + " on " + ev.GetPullRequest()}
		if ev.GetPlugin() != "" {
			cur.SnoozeEvent = &v1.ThreadSnoozeEvent{Kind: "plugin", Target: ev.GetPlugin(), Condition: "fired", Args: ev.GetArgs(), WaitingFor: ev.GetPlugin()}
		}
	}
	if cur.SnoozedUntil != nil || cur.SavedAt != nil {
		cur.ArchivedAt = nil
	}
	return &command.SnoozeThreadResult{Thread: cur}, nil
}

// SnoozeEvents is a call of Thread.SnoozeEvents.
type SnoozeEvents struct {
	ID string
}

// SnoozeEvents returns Events (default: none).
func (s *Thread) SnoozeEvents(_ context.Context, id string) (*v1.SnoozeEventsResponse, error) {
	if err := s.do(SnoozeEvents{id}); err != nil {
		return nil, err
	}
	if s.Events != nil {
		return proto.CloneOf(s.Events), nil
	}
	return &v1.SnoozeEventsResponse{}, nil
}

// Move echoes the request on Current (default: a DISCONNECTED thread without a project):
// the project (or the workspace's "<workspace>-1") as the primary, in the worktree given,
// else /worktrees/<project> (new_worktree: branch "cf/1" unless given, made_worktree and
// made_branch), else /projects/<project>.
func (s *Thread) Move(_ context.Context, p command.MoveThreadParams) (*command.MoveThreadResult, error) {
	if err := s.do(p); err != nil {
		return nil, err
	}
	if s.MoveErr != nil {
		if err := s.MoveErr(p); err != nil {
			return nil, err
		}
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_DISCONNECTED}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = p.ID
	primary := p.ProjectID
	if w := p.WorkspaceID; w != "" {
		cur.WorkspaceId = w
		if primary == "" {
			primary = w + "-1"
		}
	}
	cur.ProjectId, cur.ProjectIds = primary, []string{primary}
	res := &command.MoveThreadResult{Thread: cur, Hints: s.Hints}
	switch nw := p.NewWorktree; {
	case p.WorktreePath != "":
		cur.WorktreePath = p.WorktreePath
	case nw != nil:
		cur.WorktreePath, cur.Branch, cur.BaseRef, cur.CreatedWorktree = "/worktrees/"+primary, "cf/1", nw.GetBaseRef(), true
		if nw.GetBranch() != "" {
			cur.Branch = nw.GetBranch()
		}
		res.MadeWorktree, res.MadeBranch = true, nw.GetBranch() == ""
	default:
		cur.WorktreePath = "/projects/" + primary
	}
	return res, nil
}

// RunInThread is a call of Thread.RunIn.
type RunInThread struct {
	ID, ProjectID, WorktreePath string
}

// RunIn returns Current (default: a CONNECTED thread in workspace "w-1") with the
// requested id. A disconnected thread runs in the target at once; a live one gets it
// as pending_worktree_path. The target is worktree_path, else /worktrees/<project_id>.
func (s *Thread) RunIn(_ context.Context, id, projectID, worktreePath string) (*v1.Thread, error) {
	if err := s.do(RunInThread{id, projectID, worktreePath}); err != nil {
		return nil, err
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED, WorkspaceId: "w-1"}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = id
	path := worktreePath
	if path == "" {
		path = "/worktrees/" + projectID
	}
	if cur.GetState() == v1.ThreadState_THREAD_STATE_DISCONNECTED {
		cur.WorktreePath = path
	} else {
		cur.PendingWorktreePath = path
	}
	return cur, nil
}
