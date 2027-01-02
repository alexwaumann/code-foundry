package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/durationpb"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/model"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// optionalBool copies an optional bool (a fresh pointer: the proto's is shared by its
// message).
func optionalBool(b *bool) *bool {
	if b == nil {
		return nil
	}
	v := *b
	return &v
}

// Create spawns claude in a worktree.
func (h *Thread) Create(ctx context.Context, p command.CreateThreadParams) (*command.CreateThreadResult, error) {
	o := thread.CreateOptions{
		ProjectID: p.ProjectID, WorktreePath: p.WorktreePath, Model: p.Model, Effort: p.Effort,
		Name: p.Name, InitialPrompt: p.InitialPrompt, ComposerPrompt: p.ComposerPrompt, PermissionMode: thread.PermissionMode(p.PermissionMode),
		Attachments: p.Attachments, WorkspaceID: p.WorkspaceID, NoProject: p.NoProject,
		CreatedBy: p.CreatedBy, StartedBy: p.StartedBy, Brief: p.Brief, Labels: p.Labels, BudgetUSD: p.BudgetUSD, Notify: p.Notify || p.NotifyGroup != "", NotifyGroup: p.NotifyGroup,
		NotifyRepeat:   p.NotifyRepeat,
		ModelDefaulted: p.ModelDefaulted, EffortDefaulted: p.EffortDefaulted,
		ProjectIDs: p.ProjectIDs, Like: p.LikeThreadID, NewBranch: p.NewBranch, CheckoutMode: p.CheckoutMode,
		BackgroundSetup: p.BackgroundSetup, DraftJSON: p.DraftJSON,
	}
	if nw := p.NewWorktree; nw != nil {
		o.NewWorktree = &thread.NewWorktree{BaseRef: nw.GetBaseRef(), Branch: nw.GetBranch(), BaseFromOrigin: optionalBool(nw.BaseFromOrigin)}
	}
	var report thread.CreateReport
	o.Report = &report
	s, reused, err := h.store.CreateOnce(ctx, p.RequestID, o)
	if err != nil {
		return nil, threadError(err)
	}
	res := &command.CreateThreadResult{Thread: threadToProto(s), Reused: reused}
	// A background setup that makes worktrees has placed nothing yet, so there is nothing to
	// say about it; one that runs in a checkout has its place already.
	if !reused && (!o.BackgroundSetup || s.WorktreePath != "") {
		res.Hints = h.store.CheckoutHints(s)
	}
	if !reused && !o.BackgroundSetup {
		res.MadeWorktree, res.ExistingWorktree, res.SharedWith = report.MadeWorktree, report.ExistingWorktree, report.SharedWith
		res.WorktreeModeDropped, res.MadeBranch = report.DroppedWorktreeMode, report.MadeBranch
	}
	return res, nil
}

// Fork continues a thread's conversation in a new thread.
func (h *Thread) Fork(ctx context.Context, id, name, at, startedBy string) (*v1.Thread, error) {
	if err := h.keepChat(ctx, id); err != nil {
		return nil, err // a copy of the conversation
	}
	s, err := h.store.Fork(ctx, id, thread.ForkOptions{Name: name, At: at, StartedBy: startedBy})
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

// List returns every thread, and the retired usage ledger; with a filter, the threads
// it selects, the most recently active first (the ledger only with filter.all, which
// the other filter fields narrow like include_archived).
func (h *Thread) List(ctx context.Context, req *connect.Request[v1.ListThreadsRequest]) (*connect.Response[v1.ListThreadsResponse], error) {
	if f := req.Msg.GetFilter(); f != nil {
		threads, err := h.store.List(ctx, listOptionsFromProto(f))
		if err != nil {
			return nil, threadError(err)
		}
		res := &v1.ListThreadsResponse{Threads: make([]*v1.Thread, len(threads))}
		for i, t := range threads {
			res.Threads[i] = h.recordFor(ctx, t)
		}
		if f.GetDescendantsOf() != "" || f.GetArchiveCascadeOf() != "" {
			res.Totals = subtreeTotals(threads, res.Threads)
		}
		if snap := h.store.Snapshot(); f.GetAll() && snap != nil {
			res.RetiredUsage = retiredToProto(snap.RetiredUsage)
		}
		if f.GetIncludeRemoved() {
			removed, err := h.store.ListRemoved(ctx, listOptionsFromProto(f))
			if err != nil {
				return nil, threadError(err)
			}
			for _, r := range removed {
				res.Removed = append(res.Removed, removedToProto(r))
			}
		}
		return connect.NewResponse(res), nil
	}
	snap := h.store.Snapshot()
	res := &v1.ListThreadsResponse{Threads: threadsToProto(snap)}
	for i, p := range res.Threads {
		res.Threads[i] = h.chatRecord(ctx, p)
	}
	if snap != nil {
		res.RetiredUsage = retiredToProto(snap.RetiredUsage)
	}
	return connect.NewResponse(res), nil
}

// Get returns one thread.
func (h *Thread) Get(ctx context.Context, id string, withDetail bool) (*v1.Thread, error) {
	s, err := h.store.Get(ctx, id)
	if err != nil {
		return nil, threadError(err)
	}
	p := threadToProto(s)
	if withDetail {
		if err := h.addDetail(ctx, s, p); err != nil {
			return nil, threadError(err)
		}
	}
	return h.chatRecord(ctx, p), nil
}

// Rename sets a user-chosen name.
func (h *Thread) Rename(ctx context.Context, id, name string) (*v1.Thread, error) {
	s, err := h.store.Rename(ctx, id, name)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

// RegenerateName names the thread again by its overall task and returns it renamed.
func (h *Thread) RegenerateName(ctx context.Context, id string) (*v1.Thread, error) {
	s, err := h.store.RegenerateName(ctx, id)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

// Pin sets or clears the user's pin.
func (h *Thread) Pin(ctx context.Context, id string, pinned bool, byThreadID string) (*v1.Thread, error) {
	s, err := h.store.Pin(askedBy(ctx, byThreadID), id, pinned)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

// Archive archives (closing it and its shells, unpinning) or unarchives a thread.
func (h *Thread) Archive(ctx context.Context, id string, archived bool, byThreadID string) (*command.ArchiveThreadResult, error) {
	if archived && bySelf(asker(ctx, byThreadID), id) {
		s, deferred, err := h.store.PutAwaySelf(ctx, id, thread.PutAway{Kind: thread.PutAwayArchive})
		if err != nil {
			return nil, threadError(err)
		}
		return &command.ArchiveThreadResult{Thread: threadToProto(s), Deferred: deferred}, nil
	}
	// Who asks: a group's wake names a member archived by anyone but its subscriber.
	s, err := h.store.Archive(askedBy(ctx, byThreadID), id, archived)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.ArchiveThreadResult{Thread: threadToProto(s)}, nil
}

// Snooze snoozes a thread until p.Until (closing it and its shells, unpinning,
// unarchiving), saves it for later (p.Save: the same with no wake time), or unsnoozes
// it (neither). A thread doing either to itself goes through snoozeSelf.
func (h *Thread) Snooze(ctx context.Context, p command.SnoozeThreadParams) (*command.SnoozeThreadResult, error) {
	self := bySelf(asker(ctx, p.ByThreadID), p.ID)
	if ev := p.Event; ev != nil {
		return h.snoozeUntilEvent(ctx, p) // thread_snooze_event.go
	}
	if p.Save {
		if !p.Until.IsZero() {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("give until or save, not both"))
		}
		if self {
			return h.snoozeSelf(ctx, p.ID, thread.PutAway{Kind: thread.PutAwaySave})
		}
		s, err := h.store.SaveForLater(askedBy(ctx, p.ByThreadID), p.ID)
		if err != nil {
			return nil, threadError(err)
		}
		return &command.SnoozeThreadResult{Thread: threadToProto(s)}, nil
	}
	until := p.Until.UTC()
	if self && !until.IsZero() {
		return h.snoozeSelf(ctx, p.ID, thread.PutAway{Kind: thread.PutAwaySnooze, Until: until})
	}
	s, err := h.store.Snooze(askedBy(ctx, p.ByThreadID), p.ID, until)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.SnoozeThreadResult{Thread: threadToProto(s)}, nil
}

// ClearSnoozeEnded turns a woken thread idle at its prompt (internal/store/thread/snooze.go).
func (h *Thread) ClearSnoozeEnded(ctx context.Context, id string) (*command.ClearSnoozeEndedResult, error) {
	s, cleared, err := h.store.ClearSnoozeEnded(ctx, id)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.ClearSnoozeEndedResult{Thread: threadToProto(s), Cleared: cleared}, nil
}

// MarkUnread puts an idle thread back into "finished" (internal/store/thread/unread.go).
func (h *Thread) MarkUnread(ctx context.Context, id string) (*v1.Thread, error) {
	s, err := h.store.MarkUnread(ctx, id)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

// bySelf reports whether a request about thread id comes from that thread (by is empty
// for the user).
func bySelf(by, id string) bool { return by != "" && by == id }

// snoozeSelf is a thread snoozing itself: mid-turn that waits for the turn's end.
func (h *Thread) snoozeSelf(ctx context.Context, id string, p thread.PutAway) (*command.SnoozeThreadResult, error) {
	s, deferred, err := h.store.PutAwaySelf(ctx, id, p)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.SnoozeThreadResult{Thread: threadToProto(s), Deferred: deferred}, nil
}

// Remove forgets a thread, closing it first if needed.
func (h *Thread) Remove(ctx context.Context, id string) error {
	if err := h.store.Remove(ctx, id); err != nil {
		return threadError(err)
	}
	return nil
}

// RunIn moves a workspace thread to another member worktree.
func (h *Thread) RunIn(ctx context.Context, id, projectID, worktreePath string) (*v1.Thread, error) {
	s, err := h.store.RunIn(ctx, id, thread.RunInTarget{ProjectID: projectID, WorktreePath: worktreePath})
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

// threadListEventToProto converts a bus event (or a *thread.Snapshot) to the wire event.
func threadListEventToProto(ev thread.Event) *v1.ThreadListEvent {
	switch e := ev.(type) {
	case *thread.Snapshot:
		snap := &v1.ThreadListSnapshot{Threads: threadsToProto(e)}
		if e != nil {
			snap.RetiredUsage = retiredToProto(e.RetiredUsage)
		}
		return &v1.ThreadListEvent{Event: &v1.ThreadListEvent_Snapshot{Snapshot: snap}}
	case thread.Updated:
		return &v1.ThreadListEvent{Event: &v1.ThreadListEvent_Updated{Updated: threadToProto(e.Thread)}}
	case thread.Removed:
		return &v1.ThreadListEvent{Event: &v1.ThreadListEvent_RemovedId{RemovedId: e.ID}}
	case thread.RetiredUsage:
		return &v1.ThreadListEvent{Event: &v1.ThreadListEvent_RetiredUsage{RetiredUsage: &v1.RetiredUsage{Buckets: retiredToProto(e.Buckets)}}}
	}
	return nil
}

func threadsToProto(snap *thread.Snapshot) []*v1.Thread {
	if snap == nil {
		return nil
	}
	out := make([]*v1.Thread, len(snap.Threads))
	for i, s := range snap.Threads {
		out[i] = threadToProto(s)
	}
	return out
}

func threadToProto(s thread.Thread) *v1.Thread {
	p := &v1.Thread{
		Id:                  s.ID,
		ClaudeSessionId:     s.ClaudeSessionID,
		ProjectId:           s.ProjectID,
		ProjectIds:          s.Projects(),
		WorktreePath:        s.WorktreePath,
		Name:                s.Name,
		AutoNamed:           s.AutoNamed,
		NameProvisional:     s.NameProvisional,
		Naming:              s.Naming,
		Model:               s.Model,
		Effort:              s.Effort,
		State:               v1.ThreadState(s.State),
		Status:              v1.ThreadStatus(s.Status),
		StatusReason:        s.StatusReason,
		ExitCode:            int32(s.ExitCode),
		DisconnectReason:    s.DisconnectReason,
		LastError:           s.LastError,
		ParentId:            s.ParentID,
		PermissionMode:      v1.PermissionMode(s.PermissionMode),
		BaseRef:             s.BaseRef,
		CreatedWorktree:     s.CreatedWorktree,
		Branch:              s.Branch,
		WorkspaceId:         s.WorkspaceID,
		PendingWorktreePath: s.PendingWorktreePath,
		PendingMove:         moveToProto(s.PendingMove),
		Pinned:              s.Pinned,
		EffortPending:       s.EffortPending,
		CheckoutPaths:       checkoutPathsToProto(s),
		Setup:               setupToProto(s.Setup),
	}
	p.CreatedAt = timestamp(s.CreatedAt)
	p.LastActivityAt = timestamp(s.LastActivityAt)
	p.StatusChangedAt = timestamp(s.StatusChangedAt)
	p.ArchivedAt = timestamp(s.ArchivedAt)
	p.SnoozedUntil = timestamp(s.SnoozedUntil)
	p.SavedAt = timestamp(s.SavedAt)
	p.SnoozeEvent, p.SnoozeEndedBy = snoozeEventToProto(s.SnoozeEvent), s.SnoozeEndedBy // thread_snooze_event.go
	if s.AutoSavedAfter > 0 {
		p.AutoSavedAfter = durationpb.New(s.AutoSavedAfter)
	}
	for _, l := range s.LinkedPullRequests {
		p.LinkedPullRequests = append(p.LinkedPullRequests, linkedPullRequestToProto(l))
	}
	p.Usage, p.CostUsd, p.Unpriced = usageToProto(s.Usage)
	p.AgentRuns = agentRunsToProto(s.AgentRuns)
	all, background := s.AgentsRunning()
	p.AgentsRunning, p.BackgroundAgentsRunning = int32(all), int32(background)
	p.BackgroundShellsRunning = int32(s.BackgroundShellsRunning)
	p.BackgroundShells = backgroundShellsToProto(s.BackgroundShells) // thread_shell.go
	p.BackgroundWakePending = s.WakePending
	p.BusyTool = s.BusyTool // the running tool call, "" unless busy (busytool.go)
	p.BusyUnderPassUp = s.BusyUnderPassUp
	p.ContextTokens, p.ContextRereadUsd = s.ContextTokens, contextRereadUSD(s)
	p.ContextWindow = model.ContextWindow(s.Model)
	p.CacheExpiresAt = timestamp(s.CacheExpiresAt)
	if r := s.Retry; r != nil {
		p.Retry = &v1.ApiRetry{Attempt: int32(r.Attempt), MaxRetries: int32(r.MaxRetries), RetryAt: timestamppb.New(r.RetryAt), ErrorStatus: int32(r.Status), Error: r.Error}
	}
	metadataToProto(s, p) // thread_metadata.go
	p.Owner = s.Owner
	p.PluginEnvStale, p.PluginEnvChange = s.PluginEnvStale, s.PluginEnvChange // thread_restart.go
	p.TranscriptMissing = s.TranscriptMissing                                 // the store's transcriptmissing.go
	p.Needs, p.NeedsAnswer = string(s.Needs()), s.Needs().Answer()            // the store's needs.go
	residentToProto(s, p)                                                     // thread_resident.go
	return p
}

// threadError maps store errors to Connect codes.
func threadError(err error) error {
	var ce *connect.Error
	if errors.As(err, &ce) {
		return err
	}
	if re := removedError(err); re != nil {
		return re
	}
	if errors.Is(err, thread.ErrTranscriptMissing) {
		// No refusal of the call: the thread cannot continue, as its commands say (commandError).
		return refuse.Said(pageapi.Failed, err)
	}
	code := connect.CodeInternal
	switch {
	case errors.Is(err, thread.ErrNotFound):
		code = connect.CodeNotFound
	case errors.Is(err, thread.ErrInvalidArgument):
		code = connect.CodeInvalidArgument
	case errors.Is(err, thread.ErrFailedPrecondition), errors.Is(err, undo.ErrMoved):
		code = connect.CodeFailedPrecondition
	case errors.Is(err, thread.ErrPermissionDenied):
		code = connect.CodePermissionDenied
	case errors.Is(err, thread.ErrClosed):
		code = connect.CodeUnavailable
	case errors.Is(err, context.Canceled):
		code = connect.CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		code = connect.CodeDeadlineExceeded
	}
	return refuse.Connect(code, err)
}

// StageAttachment stores an image or PDF for a message, sent as bytes or as a path the
// daemon reads, and returns its path. A path is read as its caller may read it (openerFor).
func (h *Thread) StageAttachment(ctx context.Context, req *connect.Request[v1.StageAttachmentRequest]) (*connect.Response[v1.StageAttachmentResponse], error) {
	m := req.Msg
	var path string
	var err error
	switch {
	case m.GetPath() != "" && len(m.GetData()) > 0:
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("set either data or path, not both"))
	case m.GetPath() != "":
		if err := h.keepChatAttachment(ctx, m.GetPath()); err != nil {
			return nil, err
		}
		path, err = h.store.StageAttachmentFile(ctx, m.GetPath(), m.GetMimeType(), int(m.GetPages()), h.openerFor(ctx))
	default:
		path, err = h.store.StageAttachment(ctx, m.GetName(), m.GetMimeType(), m.GetData(), int(m.GetPages()))
	}
	if err != nil {
		return nil, threadError(err)
	}
	return connect.NewResponse(&v1.StageAttachmentResponse{Path: path}), nil
}

// ReadAttachment returns a staged attachment's bytes.
func (h *Thread) ReadAttachment(ctx context.Context, req *connect.Request[v1.ReadAttachmentRequest]) (*connect.Response[v1.ReadAttachmentResponse], error) {
	if err := h.keepChatAttachment(ctx, req.Msg.GetPath()); err != nil {
		return nil, err
	}
	data, mimeType, err := h.store.ReadAttachment(ctx, req.Msg.GetPath())
	if err != nil {
		return nil, threadError(err)
	}
	return connect.NewResponse(&v1.ReadAttachmentResponse{Data: data, MimeType: mimeType}), nil
}

// listOptionsFromProto maps ListThreadsRequest.filter to the store's options.
func listOptionsFromProto(f *v1.ThreadFilter) thread.ListOptions {
	return thread.ListOptions{
		All: f.GetAll(), IncludeArchived: f.GetIncludeArchived(), OnlyArchived: f.GetOnlyArchived(),
		Status: thread.Status(f.GetStatus()), State: thread.State(f.GetState()),
		Project: f.GetProject(), Workspace: f.GetWorkspace(), CreatedBy: f.GetCreatedBy(), Labels: f.GetLabels(),
		Owner: f.GetOwner(), Limit: int(f.GetLimit()), DescendantsOf: f.GetDescendantsOf(),
		ArchiveCascadeOf: f.GetArchiveCascadeOf(), IncludeResident: f.GetIncludeResident(),
	}
}

// subtreeTotals sets each listed thread's depth (a List with descendants_of or
// archive_cascade_of) and sums them: threads and protos are the same list.
func subtreeTotals(threads []thread.Thread, protos []*v1.Thread) *v1.ThreadTotals {
	tot := &v1.ThreadTotals{Threads: int32(len(protos))}
	for i, p := range protos {
		p.Depth = proto.Int32(int32(threads[i].Depth))
		tot.CostUsd += p.GetCostUsd()
	}
	return tot
}
