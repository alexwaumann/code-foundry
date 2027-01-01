package publicrecord

import (
	"slices"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Ember's records, as its reads and its commands give them. Ember works in the user's days, so
// the follow-ups are written in the zone that a list of them is in; every other time is in UTC.

// In is t in loc, and zero for none.
func In(t time.Time, loc *time.Location) time.Time {
	if t.IsZero() {
		return time.Time{}
	}
	return t.In(loc)
}

// EmberTask is a task of Ember's board. all are the tasks of the board.
func EmberTask(t ember.Task, all []ember.Task) pageapi.EmberTaskSummary {
	out := pageapi.EmberTaskSummary{
		ID: t.ID, Title: t.Title, Detail: t.Detail, State: EmberTaskState(t.State), ParentID: t.ParentID, ThreadID: t.ThreadID, Outcome: t.Outcome, Branch: t.Branch,
		Position: t.Position, CreatedAt: In(t.CreatedAt, time.UTC), UpdatedAt: In(t.UpdatedAt, time.UTC), EndedAt: In(t.DoneAt, time.UTC),
	}
	if p := t.Picture; p != nil {
		out.Picture = &pageapi.EmberPicture{Version: int(p.Version), Path: p.Path, Width: p.Width, Height: p.Height}
	}
	switch ember.Unclosed(t, all) {
	case ember.UnclosedReport:
		out.Unclosed = pageapi.EmberUnclosedReport
	case ember.UnclosedPieces:
		out.Unclosed = pageapi.EmberUnclosedPieces
	}
	if w := t.Thread; w != nil {
		out.Thread = &pageapi.EmberWorker{
			ID: w.ID, Name: w.Name, State: threadState(w.State), Status: threadStatus(w.Status), StatusReason: w.StatusReason,
			Report:    emberReport(w.Report, w.ReportStale),
			CreatedAt: In(w.CreatedAt, time.UTC), LastActivityAt: In(w.LastActivityAt, time.UTC), Archived: w.Archived, Saved: w.Saved, Removed: w.Removed,
			DescendantsWorking: w.Team.Working, DescendantsWaiting: w.Team.Waiting,
			Descendants: pageapi.EmberTeam{Items: []pageapi.EmberTeamMember{}, More: w.Team.Total > len(w.Team.Members), Total: w.Team.Total},
			Needs:       pageapi.ThreadNeed(w.Needs), NeedsAnswer: w.Needs.Answer(),
		}
		if w.Setup != nil {
			out.Thread.Setup = &pageapi.EmberWorkerSetup{Phase: Named[pageapi.ThreadSetupPhase](v1.ThreadSetupPhase(w.Setup.Phase)), Error: w.Setup.Error}
		}
		for _, m := range w.Team.Members {
			out.Thread.Descendants.Items = append(out.Thread.Descendants.Items, pageapi.EmberTeamMember{
				ID: m.ID, Name: m.Name, State: threadState(m.State), Status: threadStatus(m.Status), StatusReason: m.StatusReason,
				Report: emberReport(m.Report, m.ReportStale), LastActivityAt: In(m.LastActivityAt, time.UTC), Depth: m.Depth,
				Needs: pageapi.ThreadNeed(m.Needs), NeedsAnswer: m.Needs.Answer(),
			})
		}
	}
	return out
}

// emberReport is what a thread of a task reported, nil for nothing.
func emberReport(r thread.Report, stale bool) *pageapi.ThreadReport {
	if r.Status == thread.ReportNone {
		return nil
	}
	return &pageapi.ThreadReport{Status: reportStatus(r.Status), Summary: r.Summary, Data: ReportData(r.Data), CreatedAt: In(r.At, time.UTC), Stale: stale}
}

// EmberTaskList is ember.task.list of snap at now: the tasks of ids alone, in the board's order,
// and otherwise those that q chooses; with state, only those in that state. An id that snap does
// not have is an error.
func EmberTaskList(snap *ember.Snapshot, q ember.TaskQuery, ids []string, state ember.State, now time.Time) (pageapi.EmberTaskListResult, error) {
	b := ember.SelectTasks(snap.Tasks, q, now)
	if len(ids) > 0 {
		b = ember.Board{Total: len(snap.Tasks)}
		for _, id := range ids {
			if _, ok := snap.Task(id); !ok {
				return pageapi.EmberTaskListResult{}, pageapi.Errorf(pageapi.NotFound, "Ember has no task with the id %q", id)
			}
		}
		for _, t := range snap.Tasks {
			if slices.Contains(ids, t.ID) {
				b.Tasks = append(b.Tasks, t)
			}
		}
	}
	if state != ember.StateUnspecified {
		b.Tasks = slices.DeleteFunc(slices.Clone(b.Tasks), func(t ember.Task) bool { return t.State != state })
	}
	return EmberBoard(b, snap.Tasks, snap.Timers), nil
}

// EmberBoard is the tasks that b shows and Ember's timers. all are the tasks of the board, for
// what a task's pieces say of it.
func EmberBoard(b ember.Board, all []ember.Task, timers []ember.Timer) pageapi.EmberTaskListResult {
	out := pageapi.EmberTaskListResult{
		Items: make([]pageapi.EmberTaskSummary, len(b.Tasks)), More: b.More, Next: b.Next, Total: b.Total, Timers: make([]pageapi.EmberTimer, len(timers)),
	}
	for i, t := range b.Tasks {
		out.Items[i] = EmberTask(t, all)
	}
	for i, t := range timers {
		out.Timers[i] = pageapi.EmberTimer{ID: t.ID, NextAt: In(t.NextAt, time.UTC), Note: t.Note, CreatedAt: In(t.CreatedAt, time.UTC)}
		if t.Every > 0 {
			out.Timers[i].Every = thread.FormatEvery(t.Every)
		}
	}
	return out
}

// EmberTaskState is a task's state, "" for none.
func EmberTaskState(s ember.State) pageapi.EmberTaskState {
	return Named[pageapi.EmberTaskState](v1.EmberTaskState(s))
}

func threadState(s thread.State) pageapi.ThreadState {
	return Named[pageapi.ThreadState](v1.ThreadState(s))
}

func threadStatus(s thread.Status) pageapi.ThreadStatus {
	return Named[pageapi.ThreadStatus](v1.ThreadStatus(s))
}

func reportStatus(s thread.ReportStatus) pageapi.ThreadReportStatus {
	return Named[pageapi.ThreadReportStatus](v1.ThreadReportStatus(s))
}

// EmberRequest is something the user asked Ember for.
func EmberRequest(r ember.Request) pageapi.EmberRequest {
	return pageapi.EmberRequest{
		ID: r.ID, Title: r.Title, ItemID: r.ItemID, TaskIDs: orEmpty(r.TaskIDs), FollowupIDs: orEmpty(r.FollowupIDs), DecisionIDs: orEmpty(r.DecisionIDs),
		CreatedAt: In(r.CreatedAt, time.UTC), UpdatedAt: In(r.UpdatedAt, time.UTC),
	}
}

// EmberMessage is a message of the user's to Ember.
func EmberMessage(m ember.RequestMessage) pageapi.EmberMessage {
	return pageapi.EmberMessage{
		ItemID: m.ItemID, CreatedAt: In(m.At, time.UTC), Text: m.Text, Attachments: orEmpty(m.Attachments), RequestID: m.RequestID, TaskID: m.TaskID,
		Kind: Closed[pageapi.EmberMessageKind](m.Kind),
	}
}

// EmberFollowUp is a follow-up, its times in loc.
func EmberFollowUp(f ember.FollowUp, loc *time.Location) pageapi.EmberFollowUp {
	events := make([]pageapi.EmberFollowUpEvent, len(f.Events))
	for j, e := range f.Events {
		events[j] = pageapi.EmberFollowUpEvent{CreatedAt: In(e.At, loc), Kind: Closed[pageapi.EmberFollowUpEventKind](e.Kind), Text: e.Text, ItemID: e.ItemID}
	}
	return pageapi.EmberFollowUp{
		ID: f.ID, RequestID: f.RequestID, Title: f.Title, Project: f.Project, Instruction: f.Instruction, At: In(f.At, loc),
		State: Closed[pageapi.EmberFollowUpState](f.State), Revision: f.Revision, Outcome: f.Outcome, Question: f.Question, Choices: orEmpty(f.Choices),
		CreatedAt: In(f.CreatedAt, loc), UpdatedAt: In(f.UpdatedAt, loc), Events: events,
	}
}

// EmberFollowUpProposal is changes put to the user, their times in loc.
func EmberFollowUpProposal(q ember.FollowUpProposal, loc *time.Location) pageapi.EmberFollowUpProposal {
	changes := make([]pageapi.EmberFollowUpChange, len(q.Changes))
	for j, c := range q.Changes {
		changes[j] = pageapi.EmberFollowUpChange{
			Action: Closed[pageapi.EmberFollowUpAction](c.Action), ID: c.ID, Revision: c.Revision, RequestID: c.RequestID,
			Title: c.Title, Project: c.Project, Instruction: c.Instruction, At: In(c.At, loc), PreviousAt: In(c.PreviousAt, loc),
		}
	}
	return pageapi.EmberFollowUpProposal{ID: q.ID, ItemID: q.ItemID, CreatedAt: In(q.CreatedAt, loc), Changes: changes}
}

// EmberFollowUps is ember.followup.list's result: what sel chose, and every proposal of s.
func EmberFollowUps(s *ember.Snapshot, sel ember.FollowUpSelection) pageapi.EmberFollowUpListResult {
	out := pageapi.EmberFollowUpListResult{
		Zone: sel.Zone, FollowUps: make([]pageapi.EmberFollowUp, len(sel.FollowUps)),
		Proposals: make([]pageapi.EmberFollowUpProposal, len(s.FollowUpProposals)), Changes: make([]pageapi.EmberFollowUpChange, len(sel.Moves)),
		Error: s.FollowUpError,
	}
	for i, f := range sel.FollowUps {
		out.FollowUps[i] = EmberFollowUp(f, sel.Loc)
	}
	for i, q := range s.FollowUpProposals {
		out.Proposals[i] = EmberFollowUpProposal(q, sel.Loc)
	}
	for i, m := range sel.Moves {
		out.Changes[i] = pageapi.EmberFollowUpChange{Action: "move", ID: m.ID, Revision: m.Revision, At: m.At}
	}
	return out
}

// EmberMemory is one thing that Ember remembers.
func EmberMemory(e ember.MemoryEntry) pageapi.EmberMemory {
	return pageapi.EmberMemory{ID: e.ID, Kind: Closed[pageapi.EmberMemoryKind](e.Kind), Text: e.Text, Project: e.Project, Source: e.Source, Date: e.Date}
}
