package pageop

import (
	"context"
	"errors"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Ember is what the ember resources read (*ember.Store). Its snapshot is kept up to date by the
// store alone, whatever a window shows.
type Ember interface {
	Snapshot() *ember.Snapshot
	Dir() string
	MemoryPath() string
	RequestHistory(ctx context.Context) (ember.RequestHistory, error)
	Recall(ctx context.Context, around string) (ember.RecallHistory, error)
	MemoryEntries() ([]ember.MemoryEntry, error)
	ListVersions(ctx context.Context, task string) ([]ember.Version, error)
	GetVersion(ctx context.Context, task string, version uint32) (project.WorktreeCompare, error)
	GetVersionFile(ctx context.Context, task string, version uint32, path string) (project.CompareSides, error)
	ListArchives() ([]ember.Archive, error)
	ReadArchive(id string, offset int) (ember.ArchivePage, error)
	CountReset(ctx context.Context) (ember.ResetReview, error)
}

var _ Ember = (*ember.Store)(nil)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.EmberStatus, emberStatus{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.EmberBoard, emberBoard{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.EmberTask, emberTask{d}) })
}

// emberStatus is whether Ember is on and how it is.
type emberStatus struct{ Deps }

func (emberStatus) Normalize(*pageapi.None) error { return nil }

func (p emberStatus) Read(context.Context, pageapi.None) (pageapi.EmberState, error) {
	snap := p.Ember.Snapshot()
	s := snap.Status
	out := pageapi.EmberState{
		Enabled: s.Enabled, ThreadID: s.ThreadID, Dir: p.Ember.Dir(), ResetID: snap.ResetID, Epoch: s.Epoch, EpochStartedAt: utc(s.EpochStartedAt),
		ContextTokens: int(s.ContextTokens), EpochContextTokens: int(s.EpochContextTokens), Consolidating: s.Consolidating,
		LastConsolidatedAt: utc(s.LastConsolidatedAt), LastConsolidationError: s.LastConsolidationError,
		Counts: pageapi.EmberTaskCounts(s.Counts),
	}
	if s.ConsolidationUsageTotal.Calls > 0 {
		out.Consolidation = &pageapi.EmberConsolidationUse{Last: emberUse(s.LastConsolidationUsage), Total: emberUse(s.ConsolidationUsageTotal)}
	}
	return out, nil
}

func emberUse(u ember.ConsolidationUsage) pageapi.EmberUse {
	return pageapi.EmberUse{At: utc(u.At), Calls: u.Calls, InputTokens: int(u.InputTokens), OutputTokens: int(u.OutputTokens), CostUSD: u.CostUSD}
}

func (p emberStatus) Changes(pageapi.None) []plugin.Change { return p.emberChanges() }

// emberChanges is any change of the store's snapshot. Each thread that works for Ember moves it
// with everything it does.
func (d Deps) emberChanges() []plugin.Change {
	return []plugin.Change{calm(plugin.On[ember.Changed](d.Bus, nil))}
}

// emberChangesOf is a change only when of is another one. That is for a read that costs more
// than a look at the snapshot.
func (d Deps) emberChangesOf(of func(*ember.Snapshot) string) plugin.Change {
	last := of(d.Ember.Snapshot())
	return calm(plugin.On(d.Bus, func(e ember.Changed) bool {
		now := of(e.Snapshot)
		moved := now != last
		last = now
		return moved
	}))
}

// emberBoard is the tasks and the timers. The requests and the follow-ups are apart: they say
// what the user told Ember, and not everyone gets them (emberPrivate).
type emberBoard struct{ Deps }

func (emberBoard) Normalize(*pageapi.None) error { return nil }

func (p emberBoard) Read(context.Context, pageapi.None) (pageapi.EmberBoardResult, error) {
	snap := p.Ember.Snapshot()
	out := pageapi.EmberBoardResult{Tasks: make([]pageapi.EmberTaskSummary, len(snap.Tasks)), Timers: make([]pageapi.EmberTimer, len(snap.Timers))}
	for i, t := range snap.Tasks {
		out.Tasks[i] = emberTaskSummary(t, snap.Tasks)
	}
	for i, t := range snap.Timers {
		out.Timers[i] = pageapi.EmberTimer{ID: t.ID, NextAt: utc(t.NextAt), Note: t.Note, CreatedAt: utc(t.CreatedAt)}
		if t.Every > 0 {
			out.Timers[i].Every = thread.FormatEvery(t.Every)
		}
	}
	return out, nil
}

func (p emberBoard) Changes(pageapi.None) []plugin.Change { return p.emberChanges() }

// emberTask is one task of the board.
type emberTask struct{ Deps }

func (emberTask) Normalize(a *pageapi.EmberTaskArgs) error { return checkTask(a.ID) }

func checkTask(id string) error {
	if id == "" {
		return errors.New("expected a task's id")
	}
	return nil
}

func (p emberTask) Read(_ context.Context, a pageapi.EmberTaskArgs) (pageapi.EmberTaskSummary, error) {
	snap := p.Ember.Snapshot()
	t, ok := snap.Task(a.ID)
	if !ok {
		return pageapi.EmberTaskSummary{}, pageapi.Errorf(pageapi.NotFound, "Ember has no task with the id %q", a.ID)
	}
	return emberTaskSummary(t, snap.Tasks), nil
}

func (p emberTask) Changes(pageapi.EmberTaskArgs) []plugin.Change { return p.emberChanges() }

// emberTaskSummary is what a page gets of a task. all are the tasks of its board.
func emberTaskSummary(t ember.Task, all []ember.Task) pageapi.EmberTaskSummary {
	out := pageapi.EmberTaskSummary{
		ID: t.ID, Title: t.Title, Detail: t.Detail, State: emberTaskState(t.State), ParentID: t.ParentID, ThreadID: t.ThreadID, Outcome: t.Outcome, Branch: t.Branch,
		Position: t.Position, CreatedAt: utc(t.CreatedAt), UpdatedAt: utc(t.UpdatedAt), DoneAt: utc(t.DoneAt),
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
			ReportStatus: reportStatus(w.Report.Status), ReportSummary: w.Report.Summary, ReportAt: utc(w.Report.At),
			CreatedAt: utc(w.CreatedAt), LastActivityAt: utc(w.LastActivityAt), Archived: w.Archived, Saved: w.Saved, Removed: w.Removed,
			DescendantsWorking: w.Team.Working, DescendantsWaiting: w.Team.Waiting, DescendantsTotal: w.Team.Total,
		}
		if w.Setup != nil {
			out.Thread.Setup = &pageapi.EmberWorkerSetup{Phase: pageapi.EmberSetupPhase(v1.ThreadSetupPhase(w.Setup.Phase).String()), Error: w.Setup.Error}
		}
		for _, m := range w.Team.Members {
			out.Thread.Descendants = append(out.Thread.Descendants, pageapi.EmberTeamMember{
				ID: m.ID, Name: m.Name, State: threadState(m.State), Status: threadStatus(m.Status), StatusReason: m.StatusReason,
				ReportStatus: reportStatus(m.Report.Status), ReportSummary: m.Report.Summary, LastActivityAt: utc(m.LastActivityAt), Depth: m.Depth,
			})
		}
	}
	return out
}

// emberTaskState, threadState, threadStatus and reportStatus are a store's value by its name on
// the wire, "" for none.
func emberTaskState(s ember.State) pageapi.EmberTaskState {
	if s == ember.StateUnspecified {
		return ""
	}
	return pageapi.EmberTaskState(v1.EmberTaskState(s).String())
}

func threadState(s thread.State) pageapi.ThreadState {
	if v := v1.ThreadState(s); v != v1.ThreadState_THREAD_STATE_UNSPECIFIED {
		return pageapi.ThreadState(v.String())
	}
	return ""
}

func threadStatus(s thread.Status) pageapi.ThreadStatus {
	if v := v1.ThreadStatus(s); v != v1.ThreadStatus_THREAD_STATUS_UNSPECIFIED {
		return pageapi.ThreadStatus(v.String())
	}
	return ""
}

func reportStatus(s thread.ReportStatus) pageapi.EmberReportStatus {
	if v := v1.ThreadReportStatus(s); v != v1.ThreadReportStatus_THREAD_REPORT_STATUS_UNSPECIFIED {
		return pageapi.EmberReportStatus(v.String())
	}
	return ""
}

// utc is t as a page gets every time: in UTC, and zero for none.
func utc(t time.Time) time.Time {
	if t.IsZero() {
		return time.Time{}
	}
	return t.UTC()
}

// emberPrivate is for what the user and Ember say to each other and what Ember keeps of it. At
// the command line it is for the user and for Ember's own thread, as the ember commands have it.
type emberPrivate struct{ Deps }

func (p emberPrivate) CheckThread(id string) error {
	if id == p.Ember.Snapshot().Status.ThreadID {
		return nil
	}
	return pageapi.Errorf(pageapi.Invalid, "only the user and Ember can read this at the command line, not another thread")
}

// emberForUser is for what Ember itself does not get either: what was said before a reset, which
// was to be forgotten.
type emberForUser struct{ Deps }

func (emberForUser) CheckThread(string) error {
	return pageapi.Errorf(pageapi.Invalid, "only the user can read this at the command line, not a thread")
}

// emberError is an error of the Ember store with a code.
func emberError(err error) error {
	code := pageapi.Failed
	switch {
	case err == nil:
		return nil
	case errors.Is(err, context.Canceled):
		return err
	case errors.Is(err, ember.ErrInvalidArgument):
		code = pageapi.Invalid
	case errors.Is(err, ember.ErrNotFound):
		code = pageapi.NotFound
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, ember.ErrClosed):
		code = pageapi.Unavailable
	}
	return &pageapi.Error{Code: code, Err: err}
}
