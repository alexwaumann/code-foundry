package commandtest

import (
	"context"
	"slices"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// Thread is a fake command.ThreadBackend. Err, when set, is returned by every call.
// Threads returned by Create/Fork/Rename echo the request; Get returns
// Current (default: a CONNECTED thread with the requested id). List returns Current
// and Others (Cascade with archive_cascade_of).
type Thread struct {
	// The conversation RPCs (ListItems, Send, ...) are unimplemented.
	codefoundryv1connect.UnimplementedThreadServiceHandler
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
	CheckoutsResp *v1.ThreadCheckoutsResponse
	// PlacementResp is CheckPlacement's answer (nil: an empty one).
	PlacementResp *v1.CheckPlacementResponse
	// PageShown makes ShowHtml answer reused (the page's card is still live) unless the
	// request has again.
	PageShown bool
	// PassUpAsk makes PassUp answer that the question was a thread ask.
	PassUpAsk bool
	// PassUpPermission makes PassUp answer that it was a permission prompt.
	PassUpPermission bool
	// AskRepeated makes Ask answer that the question was just asked.
	AskRepeated bool
	// PageEarlier is ShowHtml's earlier_item_id when it adds a card.
	PageEarlier string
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
	MoveErr func(*v1.MoveThreadRequest) error
	// StopWaitingErr is StopWaiting's error, after the call is recorded.
	StopWaitingErr error
	// SentOrdinal is the ordinal of the item Send answers with (the message's item
	// "i-sent").
	SentOrdinal int64
	// Placement, when set, gives Create's made_worktree, made_branch, existing_worktree, shared_with
	// and worktree_mode_dropped (else made_worktree and made_branch are new_worktree's presence).
	Placement *v1.CreateThreadResponse
	// Owners is PullRequestOwner's answer by thread id (absent: the thread itself).
	Owners map[string]string
	// GetErrs and SendErrs are Get's and Send's errors by thread id (after the call is
	// recorded).
	GetErrs, SendErrs map[string]error
	// LinkErr is LinkPullRequest's error (after the call is recorded).
	LinkErr error
}

var _ command.ThreadBackend = (*Thread)(nil)

func (s *Thread) do(m proto.Message) error {
	s.record(m)
	return s.Err
}

// Create echoes the request as a STARTING thread "s1". With new_worktree the thread
// is in /worktrees/s1 with created_worktree and base_ref set. workspace_id is echoed;
// with new_workspace the thread belongs to "w-new" and runs in /worktrees/<project>
// (project_id, else the first project). With no_project it runs in /home.
func (s *Thread) Create(_ context.Context, r *connect.Request[v1.CreateThreadRequest]) (*connect.Response[v1.CreateThreadResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	m := r.Msg
	out := &v1.Thread{
		Id: "s1", ProjectId: m.GetProjectId(), WorktreePath: m.GetWorktreePath(), Model: m.GetModel(), Effort: m.GetEffort(),
		Name: m.GetName(), State: v1.ThreadState_THREAD_STATE_STARTING, PermissionMode: m.GetPermissionMode(),
		WorkspaceId: m.GetWorkspaceId(), CreatedBy: m.GetCreatedBy(), Brief: m.GetBrief(), Labels: m.GetLabels(),
		BudgetUsd: m.GetBudgetUsd(),
	}
	if nw := m.GetNewWorktree(); nw != nil {
		out.WorktreePath, out.CreatedWorktree, out.BaseRef, out.Branch = "/worktrees/s1", true, nw.GetBaseRef(), nw.GetBranch()
	}
	if m.GetNoProject() {
		out.WorktreePath = "/home"
	}
	ids := slices.Clone(m.GetProjectIds())
	if out.ProjectId != "" {
		ids = append(ids, out.ProjectId)
	}
	slices.Sort(ids)
	out.ProjectIds = slices.Compact(ids)
	res := &v1.CreateThreadResponse{Thread: out, Reused: s.Reused, Hints: s.Hints, MadeWorktree: m.GetNewWorktree() != nil, MadeBranch: m.GetNewWorktree() != nil}
	if p := s.Placement; p != nil {
		res.MadeWorktree, res.MadeBranch, res.ExistingWorktree, res.SharedWith = p.GetMadeWorktree(), p.GetMadeBranch(), p.GetExistingWorktree(), p.GetSharedWith()
		res.WorktreeModeDropped = p.GetWorktreeModeDropped()
	}
	return connect.NewResponse(res), nil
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

// Checkouts returns CheckoutsResp (an empty answer for the requested thread when nil).
func (s *Thread) Checkouts(_ context.Context, r *connect.Request[v1.ThreadCheckoutsRequest]) (*connect.Response[v1.ThreadCheckoutsResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	if s.CheckoutsResp != nil {
		return connect.NewResponse(s.CheckoutsResp), nil
	}
	return connect.NewResponse(&v1.ThreadCheckoutsResponse{Thread: &v1.Thread{Id: r.Msg.GetId()}}), nil
}

// CheckPlacement records the request and returns PlacementResp.
func (s *Thread) CheckPlacement(_ context.Context, r *connect.Request[v1.CheckPlacementRequest]) (*connect.Response[v1.CheckPlacementResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	if s.PlacementResp != nil {
		return connect.NewResponse(s.PlacementResp), nil
	}
	return connect.NewResponse(&v1.CheckPlacementResponse{}), nil
}

// Fork returns thread "s2" with ParentId set.
func (s *Thread) Fork(_ context.Context, r *connect.Request[v1.ForkThreadRequest]) (*connect.Response[v1.ForkThreadResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.ForkThreadResponse{Thread: &v1.Thread{Id: "s2", ParentId: r.Msg.GetId(), Name: r.Msg.GetName()}}), nil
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
func (s *Thread) Send(_ context.Context, r *connect.Request[v1.SendThreadMessageRequest]) (*connect.Response[v1.SendThreadMessageResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	if err := s.SendErrs[r.Msg.GetThreadId()]; err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.SendThreadMessageResponse{Item: &v1.ThreadItem{Id: "i-sent", Ordinal: s.SentOrdinal}}), nil
}

// Get returns the thread in Others with the requested id, if any; else Current with
// that id.
func (s *Thread) Get(_ context.Context, r *connect.Request[v1.GetThreadRequest]) (*connect.Response[v1.GetThreadResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	if err := s.GetErrs[r.Msg.GetId()]; err != nil {
		return nil, err
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED}
	if i := slices.IndexFunc(s.Others, func(o *v1.Thread) bool { return o.GetId() == r.Msg.GetId() }); i >= 0 {
		cur = proto.CloneOf(s.Others[i])
	} else if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = r.Msg.GetId()
	return connect.NewResponse(&v1.GetThreadResponse{Thread: cur}), nil
}

// Rename echoes the new name.
func (s *Thread) Rename(_ context.Context, r *connect.Request[v1.RenameThreadRequest]) (*connect.Response[v1.RenameThreadResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.RenameThreadResponse{Thread: &v1.Thread{Id: r.Msg.GetId(), Name: r.Msg.GetName()}}), nil
}

// RegenerateName records the request and answers with the thread named
// RegeneratedName, as the utility model would.
func (s *Thread) RegenerateName(_ context.Context, r *connect.Request[v1.RegenerateNameRequest]) (*connect.Response[v1.RegenerateNameResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.RegenerateNameResponse{Thread: &v1.Thread{Id: r.Msg.GetId(), Name: RegeneratedName, AutoNamed: true}}), nil
}

// RegeneratedName is the name the fake's RegenerateName answers with.
const RegeneratedName = "Regenerated name"

// Remove records the request; it fails for an id in FailIDs.
func (s *Thread) Remove(_ context.Context, r *connect.Request[v1.RemoveThreadRequest]) (*connect.Response[v1.RemoveThreadResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	if err := s.FailIDs[r.Msg.GetId()]; err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.RemoveThreadResponse{}), nil
}

// Pin returns Current (default: a CONNECTED thread) with the requested id and pin.
func (s *Thread) Pin(_ context.Context, r *connect.Request[v1.PinThreadRequest]) (*connect.Response[v1.PinThreadResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id, cur.Pinned = r.Msg.GetId(), r.Msg.GetPinned()
	return connect.NewResponse(&v1.PinThreadResponse{Thread: cur}), nil
}

// Archive returns Current (default: a CONNECTED thread) with the requested id:
// archiving disconnects and unpins it and sets archived_at (kept when already set);
// unarchiving clears archived_at. It fails for an id in FailIDs.
func (s *Thread) Archive(_ context.Context, r *connect.Request[v1.ArchiveThreadRequest]) (*connect.Response[v1.ArchiveThreadResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	if err := s.FailIDs[r.Msg.GetId()]; err != nil {
		return nil, err
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = r.Msg.GetId()
	if s.Deferred && r.Msg.GetArchived() && r.Msg.GetByThreadId() == cur.Id {
		return connect.NewResponse(&v1.ArchiveThreadResponse{Thread: cur, Deferred: true}), nil
	}
	if !r.Msg.GetArchived() {
		cur.ArchivedAt = nil
	} else {
		cur.State, cur.Pinned = v1.ThreadState_THREAD_STATE_DISCONNECTED, false
		if cur.ArchivedAt == nil {
			cur.ArchivedAt = timestamppb.New(time.UnixMilli(1))
		}
	}
	return connect.NewResponse(&v1.ArchiveThreadResponse{Thread: cur}), nil
}

// Snooze returns Current (default: a CONNECTED thread) with the requested id:
// snoozing unarchives it and sets snoozed_until to the request's until, or saved_at with
// save, its state and pin left as they are; neither clears both.
func (s *Thread) Snooze(_ context.Context, r *connect.Request[v1.SnoozeThreadRequest]) (*connect.Response[v1.SnoozeThreadResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = r.Msg.GetId()
	cur.SnoozedUntil, cur.SavedAt, cur.SnoozeEvent = r.Msg.GetUntil(), nil, nil
	if r.Msg.GetSave() {
		cur.SavedAt = timestamppb.New(time.UnixMilli(1))
	}
	if ev := r.Msg.GetEvent(); ev != nil {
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
	return connect.NewResponse(&v1.SnoozeThreadResponse{Thread: cur}), nil
}

// SnoozeEvents returns Events (default: none).
func (s *Thread) SnoozeEvents(_ context.Context, r *connect.Request[v1.SnoozeEventsRequest]) (*connect.Response[v1.SnoozeEventsResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	if s.Events != nil {
		return connect.NewResponse(proto.CloneOf(s.Events)), nil
	}
	return connect.NewResponse(&v1.SnoozeEventsResponse{}), nil
}

// Move echoes the request on Current (default: a DISCONNECTED thread without a project):
// the project (or the workspace's "<workspace>-1") as the primary, in the worktree given,
// else /worktrees/<project> (new_worktree: branch "cf/1" unless given, made_worktree and
// made_branch), else /projects/<project>.
func (s *Thread) Move(_ context.Context, r *connect.Request[v1.MoveThreadRequest]) (*connect.Response[v1.MoveThreadResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	if s.MoveErr != nil {
		if err := s.MoveErr(r.Msg); err != nil {
			return nil, err
		}
	}
	m := r.Msg
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_DISCONNECTED}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = m.GetId()
	primary := m.GetProjectId()
	if w := m.GetWorkspaceId(); w != "" {
		cur.WorkspaceId = w
		if primary == "" {
			primary = w + "-1"
		}
	}
	cur.ProjectId, cur.ProjectIds = primary, []string{primary}
	res := &v1.MoveThreadResponse{Thread: cur, Hints: s.Hints}
	switch nw := m.GetNewWorktree(); {
	case m.GetWorktreePath() != "":
		cur.WorktreePath = m.GetWorktreePath()
	case nw != nil:
		cur.WorktreePath, cur.Branch, cur.BaseRef, cur.CreatedWorktree = "/worktrees/"+primary, "cf/1", nw.GetBaseRef(), true
		if nw.GetBranch() != "" {
			cur.Branch = nw.GetBranch()
		}
		res.MadeWorktree, res.MadeBranch = true, nw.GetBranch() == ""
	default:
		cur.WorktreePath = "/projects/" + primary
	}
	return connect.NewResponse(res), nil
}

// RunIn returns Current (default: a CONNECTED thread in workspace "w-1") with the
// requested id. A disconnected thread runs in the target at once; a live one gets it
// as pending_worktree_path. The target is worktree_path, else /worktrees/<project_id>.
func (s *Thread) RunIn(_ context.Context, r *connect.Request[v1.RunInThreadRequest]) (*connect.Response[v1.RunInThreadResponse], error) {
	if err := s.do(r.Msg); err != nil {
		return nil, err
	}
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED, WorkspaceId: "w-1"}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = r.Msg.GetId()
	path := r.Msg.GetWorktreePath()
	if path == "" {
		path = "/worktrees/" + r.Msg.GetProjectId()
	}
	if cur.GetState() == v1.ThreadState_THREAD_STATE_DISCONNECTED {
		cur.WorktreePath = path
	} else {
		cur.PendingWorktreePath = path
	}
	return connect.NewResponse(&v1.RunInThreadResponse{Thread: cur}), nil
}
