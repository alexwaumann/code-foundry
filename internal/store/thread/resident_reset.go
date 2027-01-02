package thread

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/refuse"
)

// ResetResident replaces an idle resident's conversation. Its owner fences sends
// through SetResidentGate before reading expected and until its own reset completes.
// The gate may already be closed (a disabled resident).
//
// prepare durably records the owner's intent to finish the reset, so a failed
// transaction can be retried after a restart. It runs once,
// with the process gone and the log frozen, and must not use the store or its DB.
// On failure the conversation remains, though its idle process may have stopped.
func (m *Manager) ResetResident(ctx context.Context, id string, expected ItemsSnapshot, o ReseedOptions, prepare func() error) error {
	if prepare == nil {
		return fmt.Errorf("%w: missing resident reset preparation", ErrInvalidArgument)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	r, _, reserved, s, err := m.lifecycle(id)
	if err != nil {
		return err
	}
	if err := s.canResetResident(); err != nil {
		return err
	}
	if reserved != nil {
		return errResidentWorking
	}
	log, err := m.thread(ctx, id)
	if err != nil {
		return err
	}
	if r != nil {
		// Reject a stale request before stopping a warm process. The runner
		// checks its own live state, which can lead the published status.
		if !log.writes.TryLock() {
			return errResidentWorking
		}
		log.writes.Unlock()
		if _, err := s.AfterResidentReset(log.snapshot(), expected, o, m.opts.Now()); err != nil {
			return err
		}
		if _, err := r.call(ctx, threadCmd{stopForReset: true}); err != nil && !errors.Is(err, errProcessGone) {
			return err
		}
		if err := waitDone(ctx, r); err != nil {
			return err
		}
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return ErrClosed
	}
	rec, err := m.record(id)
	if err != nil {
		return err
	}
	// Recheck after the stop. No new start can reserve the record under mu.
	if rec.run != nil || rec.reserved != nil || rec.first != nil || rec.s.State != StateDisconnected ||
		len(m.openPassUpItems(id)) != 0 {
		return errResidentWorking
	}
	if !log.writes.TryLock() {
		return errResidentWorking
	}
	defer log.writes.Unlock()
	log.mu.Lock()
	defer log.mu.Unlock()
	if len(log.held) != 0 || len(log.takingBack) != 0 {
		return errResidentWorking
	}
	current := ItemsSnapshot{ThreadID: id, Seq: log.seq, ConversationSeq: log.seq - log.bookkeeping, Items: log.items, Agents: log.agents}
	next, err := rec.s.AfterResidentReset(current, expected, o, m.opts.Now())
	if err != nil {
		return err
	}
	commands, checked := log.offered != nil, log.mcp.status != nil
	if err := m.replaceResident(ctx, rec.s, next, log, prepare); err != nil {
		return err
	}

	retire := len(rec.s.Usage) != 0
	if retire {
		m.retired = SumUsage(m.retired, rec.s.Usage)
	}
	rec.s, rec.wait, rec.startFails, rec.unreadHold = next, waitState{}, failedStarts{}, false
	rec.passUp = passUpState{}
	log.items, log.byID, log.nextOrd = nil, map[string]int{}, 1
	log.taken, log.handled, log.turnStart, log.turnDirty = 0, 0, time.Time{}, true
	log.held, log.takingBack, log.cancelled = nil, nil, nil
	log.agents, log.commands, log.offered = nil, nil, nil
	// Its new conversation is one change, though the thread and the log have events of their own.
	defer bus.Begin(m.opts.Bus, func(event any) bool {
		switch e := event.(type) {
		case Updated:
			return e.Thread.ID == id
		case RetiredUsage:
			return true
		case ThreadEvent:
			return e.Thread() == id
		}
		return false
	})()
	m.commitLocked(rec, false)
	if retire {
		bus.Publish[Event](m.opts.Bus, RetiredUsage{Buckets: m.retired})
	}
	// What the last process reported went with it.
	if commands {
		log.seq, log.bookkeeping = log.seq+1, log.bookkeeping+1
		bus.Publish[ThreadEvent](log.bus, SlashCommandsChanged{ThreadID: id, Seq: log.seq})
	}
	if checked {
		log.seq, log.bookkeeping = log.seq+1, log.bookkeeping+1
		bus.Publish[ThreadEvent](log.bus, McpChanged{ThreadID: id, Seq: log.seq})
	}
	log.seq++
	bus.Publish[ThreadEvent](log.bus, ItemsReset{ThreadID: id, Seq: log.seq})
	return nil
}

var errResidentWorking = refuse.Passing("%w: the resident still has work in progress", ErrFailedPrecondition)

func (s Thread) canResetResident() error {
	if s.Kind != KindResident {
		return fmt.Errorf("%w: thread %s is not a resident", ErrFailedPrecondition, s.ID)
	}
	running, _ := s.AgentsRunning()
	if !Meets(CondIdle, s) || s.State == StateClosing || s.PendingRequestID != "" || s.PassedUp > 0 || s.BusyUnderPassUp ||
		s.PendingFirst != nil || s.ReseedPending || s.EffortPending || s.PendingMove != nil || s.PendingWorktreePath != "" ||
		s.Retry != nil || s.BackgroundWork() || running != 0 || s.setupUnfinished() {
		return errResidentWorking
	}
	return nil
}

// AfterResidentReset computes the replacement row, shared with threadtest.Fake.
// The conversation's sequence guards against edits even if undone, and the items guard
// against an incomplete archive or a snapshot from a previous daemon's sequence. Seq
// itself also moves with bookkeeping, which is no reason to review a reset again.
func (s Thread) AfterResidentReset(current, expected ItemsSnapshot, o ReseedOptions, now time.Time) (Thread, error) {
	if err := s.canResetResident(); err != nil {
		return Thread{}, err
	}
	if expected.ThreadID != s.ID || current.ThreadID != s.ID || current.ConversationSeq != expected.ConversationSeq || !reflect.DeepEqual(current.Items, expected.Items) {
		return Thread{}, refuse.Changed("%w: the resident conversation changed before reset", ErrFailedPrecondition)
	}
	if len(current.Pending) != 0 {
		return Thread{}, errResidentWorking
	}
	for _, a := range current.Agents {
		if a.Status == AgentRunning {
			return Thread{}, errResidentWorking
		}
	}
	for _, it := range current.Items {
		if it.Queued || it.Streaming || it.Tool != nil && it.Tool.Status == ToolRunning || it.Request != nil && it.Request.State == RequestPending {
			return Thread{}, errResidentWorking
		}
	}
	sd, err := cleanSeed(o.SystemPromptAppend, o.AddDirs, o.Prefix)
	if err != nil {
		return Thread{}, err
	}
	s.applySeed(sd)
	s.resetContext()
	s.State, s.DisconnectReason, s.ExitCode, s.LastError = StateDisconnected, ReasonReseed, 0, ""
	s.Status, s.StatusReason, s.StatusChangedAt = StatusIdle, "", now
	s.ClaudeSessionID, s.MemoryHash, s.ResumeNote = "", "", ResumeNote{}
	s.TurnStartedAt, s.HandledThrough, s.LastActivityAt = time.Time{}, 0, now
	s.Report, s.Asked, s.BudgetHitUSD = Report{}, nil, 0
	s.Transcripts, s.AgentRuns, s.Usage = nil, nil, nil
	return s, nil
}

// stopForResidentReset runs on the process goroutine. Never queue a reset for
// later or interrupt a turn that raced the caller's idle check.
func (r *runner) stopForResidentReset() error {
	in := r.idleInputs(r.m.opts.Now())
	if r.st.wantRestart || r.reseedPending || in.effortChange || reseedHoldOf(in) != "" {
		return errResidentWorking
	}
	r.beginClose()
	return nil
}

// replaceResident holds the subscription and MCP persistence locks through the
// transaction. The caller holds m.mu and log.mu. No state changes before commit.
func (m *Manager) replaceResident(ctx context.Context, prev, next Thread, log *threadLog, prepare func() error) error {
	s := m.subs
	s.mu.Lock()
	defer s.mu.Unlock()
	if q := s.queues[prev.ID]; q != nil && q.active && !q.holding {
		return errResidentWorking
	}
	log.saveMu.Lock()
	defer log.saveMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := prepare(); err != nil {
		return fmt.Errorf("thread: prepare resident reset: %w", err)
	}
	// The marker is durable. Finish the transaction even if the caller left.
	ctx = context.WithoutCancel(ctx)
	tx, err := m.opts.DB.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("thread: begin resident reset: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := saveThread(ctx, tx, next); err != nil {
		return err
	}
	// The next process must not rescan old transcripts and repopulate the
	// agents panel. Retain the usage totals without their sources.
	if err := retireUsageTx(ctx, tx, prev.ID, prev.Usage); err != nil {
		return err
	}
	for _, query := range []string{
		// thread_items_search_gone removes the search documents and FTS rows.
		"DELETE FROM thread_items WHERE thread_id = ?",
		"DELETE FROM search_backfill WHERE thread_id = ?",
		"DELETE FROM thread_cache WHERE thread_id = ?",
		"DELETE FROM thread_transcripts WHERE thread_id = ?",
		"DELETE FROM thread_agent_runs WHERE thread_id = ?",
		"DELETE FROM thread_usage WHERE thread_id = ?",
		"DELETE FROM thread_source_usage WHERE thread_id = ?",
		"DELETE FROM thread_subscriptions WHERE subscriber_thread_id = ?",
	} {
		if _, err := tx.ExecContext(ctx, query, prev.ID); err != nil {
			return fmt.Errorf("thread: reset resident %s: %w", prev.ID, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("thread: commit resident reset: %w", err)
	}

	// Ignore even a check whose save has yet to catch up with its publication.
	log.mcp = mcpState{issued: log.mcp.issued, applied: log.mcp.issued, saved: log.mcp.issued}
	s.resetSubscriberLocked(prev.ID)
	return nil
}

// resetSubscriberLocked mirrors the committed deletion. A reset does not
// archive the thread: subscriptions and wakes owned by others stay intact.
func (s *subscriptions) resetSubscriberLocked(id string) {
	s.dropWakesLocked(id, nil)
	for sid, r := range s.byID {
		if r.s.SubscriberID == id {
			s.notePluginLocked(r.s, false)
			delete(s.byID, sid)
		}
	}
	owned := func(_ string, sub Subscription) bool { return sub.SubscriberID == id }
	maps.DeleteFunc(s.ended, owned)
	for target, held := range s.held {
		maps.DeleteFunc(held, owned)
		if len(held) == 0 {
			delete(s.held, target)
		}
	}
	delete(s.groups, id)
	delete(s.groupArchived, id)
	delete(s.sent, id)
	delete(s.noted, id)
	delete(s.reportedAtStop, id)
	s.syncWatchLocked()
	s.changedLocked(id)
}
