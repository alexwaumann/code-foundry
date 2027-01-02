package ember

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sync/atomic"
	"time"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// A wall-clock check bounds lateness across sleep and clock changes. The
// shorter timer tracks the exact due time. A cold start gets its own bounded
// handshake window, checked again by the runner at the actual send.
const (
	followUpPoll  = time.Second
	followUpGrace = 2 * time.Second
	followUpStart = 15 * time.Second
	followUpStall = 30 * time.Minute
)

// One group owns the resident turn. Replaced, never mutated, under s.mu.
// Only running is persisted. A restart cannot establish whether that turn
// had effects, so it never sends it again without the user's explicit retry.
type followUpRun struct {
	threadID string
	started  time.Time
	itemID   string
	ordinal  int64
	failure  string
	stopped  *atomic.Bool // shared with the runner through the handshake
}

func newFollowUpRun(threadID string, now time.Time) *followUpRun {
	return &followUpRun{threadID: threadID, started: now, stopped: new(atomic.Bool)}
}

func (s *Store) checkFollowUpsSoon() {
	select {
	case s.followUps.check <- struct{}{}:
	default:
	}
}

// Unsent after a failed handshake and a turn that ended without a receipt
// should be recoverable promptly, even if the thread status did not change.
func (s *Store) followUpEvent(event thread.ThreadEvent) {
	if event.Thread() != s.Snapshot().Status.ThreadID {
		return
	}
	switch e := event.(type) {
	case thread.ItemAppended:
		if e.Item.Kind != thread.KindTurnEnd || e.Item.ParentToolUseID != "" {
			return
		}
	case thread.ItemUpdated:
		if e.Item.Origin != thread.OriginWake {
			return
		}
	case thread.ItemsReset:
	default:
		return
	}
	s.checkFollowUpsSoon()
}

func (s *Store) followUpLoop() {
	defer s.wg.Done()
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-s.followUps.check:
		case <-timer.C:
		}
		if s.ctx.Err() != nil {
			return
		}
		run, group, wait := s.nextFollowUps()
		if run != nil {
			s.sendFollowUps(run, group)
			s.checkFollowUpsSoon()
		}
		if wait > 0 {
			timer.Reset(wait)
		} else {
			timer.Stop()
		}
	}
}

// nextFollowUps is the sole dispatcher. Claim all due entries in one durable
// write before calling Send without Ember's lock. Concurrent user actions
// either precede this write or see the new revisions.
func (s *Store) nextFollowUps() (*followUpRun, []FollowUp, time.Duration) {
	observed, reason := s.observeFollowUpRun(s.ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	u := &s.followUps
	if s.resetting.Load() || u.unreadable || s.ctx.Err() != nil {
		return nil, nil, 0
	}
	if observed != u.run {
		// An explicit action replaced the run during the thread read. Its
		// commit already signaled another check.
		return nil, nil, 0
	}
	now := s.opts.Now().UTC()
	if reason == "" {
		reason = s.runFailureLocked(u.run, now)
	}
	run := u.run
	if reason != "" {
		run = nil
	}
	b := u.book
	changed := false
	var wait time.Duration
	var resident thread.Thread
	var blocked string
	checked := false
	for i, f := range b.Entries {
		switch f.State {
		case "running":
			if reason == "" {
				continue
			}
			f.miss(now, reason)
		case "scheduled":
			if d := f.At.Sub(now); d > 0 {
				if wait == 0 || d < wait {
					wait = min(d, followUpPoll)
				}
				continue
			}
			if !checked {
				resident, blocked = s.canWakeLocked()
				checked = true
			}
			why := blocked
			if !f.At.After(u.unavailableThrough) || now.Sub(f.At) > followUpGrace {
				why = "Ember was unavailable at the scheduled time."
			} else if _, err := s.requestLocked(f.RequestID); err != nil {
				why = "Ember could not verify the original request."
			}
			if why != "" {
				f.miss(now, why)
			} else {
				if run == nil {
					run = newFollowUpRun(resident.ID, now)
				}
				f.transition(now, "running", "running", "Scheduled check started", "")
			}
		default:
			continue
		}
		if !changed {
			b = b.edit()
			changed = true
		}
		b.Entries[i] = f
	}
	if changed {
		if err := s.saveFollowUpsLocked(s.ctx, b); err != nil {
			// Retry recording the miss, never a failed claim's dispatch.
			u.unavailableThrough = now
			return nil, nil, followUpPoll
		}
		u.run = run
	}
	if run == nil {
		return nil, nil, wait
	}
	if run.itemID != "" {
		// Backstop for a dropped bus event.
		if wait == 0 {
			wait = 5 * time.Second
		}
		return nil, nil, wait
	}
	var group []FollowUp
	for _, f := range b.Entries {
		if f.State == "running" {
			group = append(group, f)
		}
	}
	return run, group, 0
}

func (f *FollowUp) miss(now time.Time, why string) {
	f.transition(now, "missed", "missed", why, "")
	f.Outcome = why
}

func (s *Store) canWakeLocked() (thread.Thread, string) {
	res, ok := residentOf(s.opts.Threads.Snapshot())
	switch {
	case !s.enabled || !s.opts.Config().Enabled:
		return res, "Ember is off."
	case !ok || s.enableFailed:
		return res, "Ember is unavailable."
	case s.followUps.run == nil && slices.ContainsFunc(s.followUps.book.Entries, func(f FollowUp) bool { return f.State == "running" }):
		return res, "Ember is recovering an interrupted follow-up."
	case s.followUps.run != nil || s.consolidating || res.ReseedPending || res.WakePending ||
		res.State == thread.StateStarting || res.State == thread.StateClosing ||
		res.PendingRequestID != "" || res.Status == thread.StatusBusy:
		return res, "Ember is busy or waiting for a decision."
	case res.StatusReason == thread.ReasonBudgetReached || res.StatusReason == thread.ReasonWakeLimit:
		return res, "Ember is paused at a budget or wake limit."
	}
	return res, ""
}

const unfinishedFollowUp = "Ember's turn ended without an outcome or a question. Check for partial work before retrying."

func (s *Store) runFailureLocked(r *followUpRun, now time.Time) string {
	if r == nil {
		return "The daemon restarted during this follow-up. Check for partial work before retrying."
	}
	if r.failure != "" {
		return r.failure
	}
	res, ok := residentOf(s.opts.Threads.Snapshot())
	switch {
	case r.stopped.Load() || !s.enabled || !s.opts.Config().Enabled || !ok || res.ID != r.threadID || s.enableFailed:
		return "Ember became unavailable during this follow-up."
	case r.itemID == "" || res.State == thread.StateStarting:
		if now.Sub(r.started) > followUpStart {
			return "Ember could not start this follow-up in time."
		}
	case res.State == thread.StateDisconnected || res.State == thread.StateClosing || res.Status == thread.StatusError:
		return "Ember stopped during this follow-up. Check for partial work before retrying."
	case res.HandledThrough >= r.ordinal:
		return unfinishedFollowUp
	case now.Sub(latest(res.LastActivityAt, r.started)) > followUpStall:
		return "No progress from Ember. Check for partial work before retrying."
	}
	return ""
}

// Send may return an item before a handshake or even swallow a start
// failure. Observe the exact item, not an unrelated result, an assistant's
// text or a status change. WakeReceipt takes thread locks, so read outside mu.
func (s *Store) observeFollowUpRun(ctx context.Context) (*followUpRun, string) {
	s.mu.Lock()
	r := s.followUps.run
	s.mu.Unlock()
	if r == nil || r.itemID == "" || r.failure != "" {
		return r, ""
	}
	it, handled, err := s.opts.Threads.WakeReceipt(ctx, r.threadID, r.itemID)
	if err != nil {
		return r, "Ember could not verify the wake. Check for partial work before retrying."
	}
	if !acceptedWake(it) || it.Ordinal != r.ordinal {
		return r, "Ember did not receive the wake."
	}
	if handled {
		return r, unfinishedFollowUp
	}
	return r, ""
}

func acceptedWake(it thread.Item) bool {
	return it.ID != "" && it.Ordinal > 0 && it.Kind == thread.KindUserMessage && it.Origin == thread.OriginWake &&
		!it.Unsent && !it.Queued && !it.Cancelled
}

func (s *Store) sendFollowUps(r *followUpRun, group []FollowUp) {
	msg, err := s.followUpWake(r, group)
	var it thread.Item
	if s.opts.Now().UTC().Sub(r.started) > followUpGrace {
		err = refuse.Passing("%w: the wake was delayed before dispatch", ErrFailedPrecondition)
	}
	if err == nil {
		ctx, cancel := context.WithTimeout(s.ctx, followUpStart)
		defer cancel()
		it, err = s.opts.Threads.Send(ctx, r.threadID, msg)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.followUps.run != r {
		return
	}
	next := *r
	switch {
	case err != nil:
		next.failure = fmt.Sprintf("Could not wake Ember (%v).", err)
	case !acceptedWake(it):
		next.failure = "Ember did not receive the wake."
	default:
		next.itemID, next.ordinal = it.ID, it.Ordinal
	}
	if next.failure != "" {
		next.stopped.Store(true)
	}
	s.followUps.run = &next
}

func (s *Store) followUpWake(r *followUpRun, group []FollowUp) (thread.Message, error) {
	public := make([]FollowUp, len(group))
	for i, f := range group {
		public[i] = f.Public()
	}
	data, err := json.Marshal(struct {
		Kind      string     `json:"kind"`
		FollowUps []FollowUp `json:"followUps"`
	}{"follow-up", public})
	if err != nil {
		return thread.Message{}, fmt.Errorf("encode follow-ups: %w", err)
	}
	title := "User-confirmed follow-up"
	if len(group) != 1 {
		title = fmt.Sprintf("%d user-confirmed follow-ups", len(group))
	}
	receipts := make(map[string]int, len(group))
	for _, f := range group {
		receipts[f.ID] = f.Revision
	}
	return thread.Message{
		Origin: thread.OriginWake, WakeTitle: title, WakeJSON: string(data),
		Text: "[code-foundry wake] " + title + "\n" + string(data) + `
Check code-foundry ember followup list --state running --json before acting. Only handle matching IDs and revisions. Respect the original conditions, constraints and explicit answers in each history. Check for partial work before retrying. Never infer extra permission.
For each follow-up, record its outcome or ask for a decision before ending this turn.
code-foundry ember followup act <id> --revision <N> --action deliver --text "outcome"
code-foundry ember followup act <id> --revision <N> --action ask --text "question" [--choices '["one","two"]']
Give the user one combined update, respecting any conditions on notification.`,
		WakeGuard: func() error {
			elapsed := s.opts.Now().UTC().Sub(r.started)
			if s.ctx.Err() != nil || r.stopped.Load() || !s.opts.Config().Enabled || elapsed < 0 || elapsed > followUpStart {
				return fmt.Errorf("%w: follow-up wake expired or Ember is off", thread.ErrFailedPrecondition)
			}
			matched := 0
			for _, f := range s.Snapshot().FollowUps {
				if f.State == "running" && receipts[f.ID] == f.Revision {
					matched++
				}
			}
			if matched != len(receipts) {
				return refuse.Changed("%w: follow-up changed", thread.ErrFailedPrecondition)
			}
			return nil
		},
	}, nil
}
