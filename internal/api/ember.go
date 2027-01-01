package api

import (
	"context"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// EmberStore is the Ember store (*ember.Store) as EmberService reads it. The board is
// changed by the ember.* commands, not this service.
type EmberStore interface {
	Snapshot() *ember.Snapshot
	EmberVersions
}

var _ EmberStore = (*ember.Store)(nil)

// Ember implements codefoundryv1connect.EmberServiceHandler over the Ember
// store.
type Ember struct {
	store EmberStore
	bus   *bus.Bus
	beat  time.Duration // WatchBoard's heartbeat interval; zero is HeartbeatInterval (tests shorten it)
}

var _ codefoundryv1connect.EmberServiceHandler = (*Ember)(nil)

// NewEmber returns an EmberService handler. b must be the bus the store publishes
// ember.Changed on.
func NewEmber(store EmberStore, b *bus.Bus) *Ember { return &Ember{store: store, bus: b} }

// Route mounts the service.
func (h *Ember) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewEmberServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// WatchBoard sends the board, then the board again after every change, and a heartbeat
// after HeartbeatInterval without one (see heartbeat.proto).
func (h *Ember) WatchBoard(ctx context.Context, _ *connect.Request[v1.WatchEmberBoardRequest], stream *connect.ServerStream[v1.EmberBoard]) error {
	sub := bus.Subscribe[ember.Changed](h.bus, watchBuffer)
	defer sub.Close()
	if err := stream.Send(emberBoardToProto(h.store.Snapshot())); err != nil {
		return err
	}
	beat := newHeartbeat(h.beat)
	defer beat.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-beat.C():
			beat.Reset()
			if err := stream.Send(&v1.EmberBoard{Heartbeat: &v1.StreamHeartbeat{}}); err != nil {
				return err
			}
		case _, ok := <-sub.C():
			if !ok {
				return nil
			}
			// Every event carries the whole board: the latest one says it all.
			for len(sub.C()) > 0 {
				<-sub.C()
			}
			beat.Reset()
			if err := stream.Send(emberBoardToProto(h.store.Snapshot())); err != nil {
				return err
			}
		}
	}
}

// emberBoardToProto converts a snapshot to the wire board.
func emberBoardToProto(s *ember.Snapshot) *v1.EmberBoard {
	out := &v1.EmberBoard{ResetId: s.ResetID, Status: emberStatusToProto(s.Status), Tasks: make([]*v1.EmberTask, len(s.Tasks))}
	for i, t := range s.Tasks {
		out.Tasks[i] = emberTaskToProto(t)
	}
	for _, r := range s.Requests {
		out.Requests = append(out.Requests, &v1.EmberRequest{
			Id: r.ID, Title: r.Title, ItemId: r.ItemID, TaskIds: r.TaskIDs,
			FollowupIds: r.FollowupIDs, DecisionIds: r.DecisionIDs,
			CreatedAt: timestamp(r.CreatedAt), UpdatedAt: timestamp(r.UpdatedAt),
		})
	}
	out.FollowUpError = s.FollowUpError
	for _, f := range s.FollowUps {
		row := &v1.EmberFollowUp{
			Id: f.ID, RequestId: f.RequestID, Title: f.Title, Project: f.Project, Instruction: f.Instruction,
			At: timestamp(f.At), State: f.State, Revision: int32(f.Revision),
			Outcome: f.Outcome, Question: f.Question, Choices: f.Choices,
			CreatedAt: timestamp(f.CreatedAt), UpdatedAt: timestamp(f.UpdatedAt),
		}
		for _, e := range f.Events {
			row.Events = append(row.Events, &v1.EmberFollowUpEvent{Kind: e.Kind, At: timestamp(e.At), Text: e.Text, ItemId: e.ItemID})
		}
		out.FollowUps = append(out.FollowUps, row)
	}
	for _, p := range s.FollowUpProposals {
		proposal := &v1.EmberFollowUpProposal{Id: p.ID, ItemId: p.ItemID, CreatedAt: timestamp(p.CreatedAt)}
		for _, c := range p.Changes {
			proposal.Changes = append(proposal.Changes, &v1.EmberFollowUpChange{
				Action: c.Action, Id: c.ID, Revision: int32(c.Revision), RequestId: c.RequestID,
				Title: c.Title, Project: c.Project, Instruction: c.Instruction,
				At: timestamp(c.At), PreviousAt: timestamp(c.PreviousAt),
			})
		}
		out.FollowUpProposals = append(out.FollowUpProposals, proposal)
	}
	for _, t := range s.Timers {
		out.Timers = append(out.Timers, emberTimerToProto(t))
	}
	return out
}

// emberTimerToProto converts one of Ember's timers.
func emberTimerToProto(t ember.Timer) *v1.EmberTimer {
	out := &v1.EmberTimer{Id: t.ID, NextAt: timestamp(t.NextAt), Note: t.Note, CreatedAt: timestamp(t.CreatedAt)}
	if t.Every > 0 {
		out.Every = thread.FormatEvery(t.Every)
	}
	return out
}

// emberStatusToProto converts Ember's status.
func emberStatusToProto(s ember.Status) *v1.EmberStatus {
	return &v1.EmberStatus{
		Enabled: s.Enabled, ThreadId: s.ThreadID, Epoch: int32(s.Epoch), EpochStartedAt: timestamp(s.EpochStartedAt),
		ContextTokens: s.ContextTokens, EpochContextTokens: s.EpochContextTokens, Consolidating: s.Consolidating,
		LastConsolidatedAt: timestamp(s.LastConsolidatedAt), LastConsolidationError: s.LastConsolidationError,
		Counts: &v1.EmberTaskCounts{
			Todo: int32(s.Counts.Todo), Doing: int32(s.Counts.Doing), Blocked: int32(s.Counts.Blocked),
			Done: int32(s.Counts.Done), Cancelled: int32(s.Counts.Cancelled),
		},
	}
}

// emberTaskToProto converts a task with its worker's progress.
func emberTaskToProto(t ember.Task) *v1.EmberTask {
	out := &v1.EmberTask{
		Id: t.ID, Title: t.Title, Detail: t.Detail, State: v1.EmberTaskState(t.State), ParentId: t.ParentID, ThreadId: t.ThreadID,
		Outcome: t.Outcome, Branch: t.Branch, Position: int32(t.Position), CreatedAt: timestamp(t.CreatedAt), UpdatedAt: timestamp(t.UpdatedAt),
		DoneAt: timestamp(t.DoneAt),
	}
	if p := t.Picture; p != nil {
		out.Picture = &v1.EmberTaskPicture{Version: p.Version, Path: p.Path, Width: uint32(p.Width), Height: uint32(p.Height)}
	}
	if w := t.Thread; w != nil {
		out.Thread = &v1.EmberTaskThread{
			Id: w.ID, Name: w.Name, State: v1.ThreadState(w.State), Status: v1.ThreadStatus(w.Status), StatusReason: w.StatusReason,
			ReportStatus: v1.ThreadReportStatus(w.Report.Status), ReportSummary: w.Report.Summary, ReportAt: timestamp(w.Report.At),
			CreatedAt: timestamp(w.CreatedAt), LastActivityAt: timestamp(w.LastActivityAt), Archived: w.Archived, Saved: w.Saved, Removed: w.Removed,
			DescendantsWorking: int32(w.Team.Working), DescendantsWaiting: int32(w.Team.Waiting), DescendantsTotal: int32(w.Team.Total),
			Setup: setupToProto(w.Setup), Needs: string(w.Needs), NeedsAnswer: w.Needs.Answer(),
		}
		for _, m := range w.Team.Members {
			out.Thread.Descendants = append(out.Thread.Descendants, &v1.EmberTaskDescendant{
				Id: m.ID, Name: m.Name, Status: v1.ThreadStatus(m.Status), StatusReason: m.StatusReason,
				ReportStatus: v1.ThreadReportStatus(m.Report.Status), ReportSummary: m.Report.Summary, State: v1.ThreadState(m.State),
				LastActivityAt: timestamp(m.LastActivityAt), Depth: int32(m.Depth), Needs: string(m.Needs), NeedsAnswer: m.Needs.Answer(),
			})
		}
	}
	return out
}
