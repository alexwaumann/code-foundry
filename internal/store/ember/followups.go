package ember

import (
	"context"
	"crypto/rand"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// ProposeFollowUps only stages a review. The scheduling message can address
// several requests, so validate it independently of each request's origin.
func (s *Store) ProposeFollowUps(ctx context.Context, itemID string, changes []FollowUpChange) (FollowUpProposal, error) {
	if len(changes) == 0 || itemID == "" {
		return FollowUpProposal{}, fmt.Errorf("%w: give a delivered user message and at least one change", ErrInvalidArgument)
	}
	if _, err := s.RequestHistory(ctx); err != nil {
		return FollowUpProposal{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.followUpWritableLocked(ctx); err != nil {
		return FollowUpProposal{}, err
	}
	if err := s.followUpSourceLocked(itemID); err != nil {
		return FollowUpProposal{}, err
	}
	now := s.opts.Now().UTC()
	p := FollowUpProposal{ID: "fp-" + rand.Text(), ItemID: itemID, CreatedAt: now}
	seen := map[string]bool{}
	for i, raw := range changes {
		c, err := s.prepareFollowUpLocked(raw, now)
		if err != nil {
			return FollowUpProposal{}, fmt.Errorf("change %d: %w", i+1, err)
		}
		if seen[c.ID] {
			return FollowUpProposal{}, fmt.Errorf("%w: follow-up %s appears more than once", ErrInvalidArgument, c.ID)
		}
		seen[c.ID] = true
		p.Changes = append(p.Changes, c)
	}
	b := s.followUps.book.edit()
	b.Proposals = append(b.Proposals, p)
	if err := s.saveFollowUpsLocked(ctx, b); err != nil {
		return FollowUpProposal{}, err
	}
	p.Changes = slices.Clone(p.Changes)
	return p, nil
}

func (s *Store) followUpSourceLocked(id string) error {
	if !slices.ContainsFunc(s.chat, func(m RequestMessage) bool { return m.ItemID == id }) {
		return fmt.Errorf("%w: no delivered user message %s", ErrNotFound, id)
	}
	return nil
}

func followUpTime(at, now time.Time) error {
	if !at.After(now) || at.UTC().Year() > 9999 {
		return fmt.Errorf("%w: choose a future time for the follow-up", ErrInvalidArgument)
	}
	return nil
}

func (s *Store) prepareFollowUpLocked(c FollowUpChange, now time.Time) (FollowUpChange, error) {
	if !c.PreviousAt.IsZero() {
		return c, fmt.Errorf("%w: previousAt is filled in by Ember", ErrInvalidArgument)
	}
	switch c.Action {
	case "create":
		if c.ID != "" || c.Revision != 0 || c.RequestID == "" {
			return c, fmt.Errorf("%w: create needs a request id, the follow-up id and revision are assigned on review", ErrInvalidArgument)
		}
		if _, err := s.requestLocked(c.RequestID); err != nil {
			return c, err
		}
		for _, field := range []struct {
			name  string
			value *string
			max   int
		}{{"title", &c.Title, maxTitle}, {"project", &c.Project, 250}, {"instruction", &c.Instruction, maxDetail}} {
			v, err := cleanText(field.name, *field.value, field.max)
			if err != nil {
				return c, err
			}
			if field.name != "project" && v == "" {
				return c, fmt.Errorf("%w: a follow-up needs a %s", ErrInvalidArgument, field.name)
			}
			if field.name != "instruction" && strings.ContainsAny(v, "\r\n") {
				return c, fmt.Errorf("%w: the %s must fit on one line", ErrInvalidArgument, field.name)
			}
			*field.value = v
		}
		c.ID, c.Revision = "fu-"+rand.Text(), 1
	case "move", "cancel":
		if c.RequestID != "" || c.Title != "" || c.Project != "" || c.Instruction != "" || c.Action == "cancel" && !c.At.IsZero() {
			return c, fmt.Errorf("%w: %s cannot change other follow-up details", ErrInvalidArgument, c.Action)
		}
		f, err := s.followUps.book.target(c.ID, c.Revision)
		if err != nil {
			return c, err
		}
		if err := f.canReschedule(c.Action, now, true); err != nil {
			return c, err
		}
		c.RequestID, c.Title, c.Project, c.Instruction, c.PreviousAt = f.RequestID, f.Title, f.Project, f.Instruction, f.At
	default:
		return c, fmt.Errorf("%w: expected create, move or cancel", ErrInvalidArgument)
	}
	c.At = c.At.UTC()
	if c.Action != "cancel" {
		if err := followUpTime(c.At, now); err != nil {
			return c, err
		}
	}
	return c, nil
}

func (f FollowUp) canReschedule(action string, now time.Time, proposal bool) error {
	switch f.State {
	case "scheduled":
		// A batch must still match its preview. A direct cancellation or
		// move may win the race with a due, as yet unclaimed, wake.
		if proposal && !f.At.After(now) {
			return refuse.Changed("%w: follow-up %s is already due, refresh and try again", ErrFailedPrecondition, f.ID)
		}
		return nil
	case "missed":
		return nil
	case "needs":
		if action == "cancel" {
			return nil
		}
	}
	return f.cannot(action)
}

func (f FollowUp) cannot(action string) error {
	return fmt.Errorf("%w: cannot %s follow-up %s while it is %s", ErrFailedPrecondition, action, f.ID, f.State)
}

// DecideFollowUps consumes exactly the proposal the user saw. All checks and
// edits run against one private copy. A failed decision changes no receipts
// and leaves the proposal available for explicit rejection.
func (s *Store) DecideFollowUps(ctx context.Context, proposalID string, approve bool) error {
	if approve {
		if _, err := s.RequestHistory(ctx); err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.followUpWritableLocked(ctx); err != nil {
		return err
	}
	b := s.followUps.book.edit()
	i := slices.IndexFunc(b.Proposals, func(p FollowUpProposal) bool { return p.ID == proposalID })
	if i < 0 {
		return fmt.Errorf("%w: no pending follow-up proposal %s", ErrNotFound, proposalID)
	}
	p := b.Proposals[i]
	b.Proposals = slices.Delete(b.Proposals, i, i+1)
	if approve {
		if err := s.followUpSourceLocked(p.ItemID); err != nil {
			return err
		}
		now := s.opts.Now().UTC()
		for _, c := range p.Changes {
			if c.Action != "cancel" && !c.At.After(now) {
				return fmt.Errorf("%w: the proposed time for %q passed, request a new proposal", ErrFailedPrecondition, c.Title)
			}
			if c.Action == "create" {
				if _, err := s.requestLocked(c.RequestID); err != nil {
					return err
				}
				f := FollowUp{ID: c.ID, CreatedAt: now, RequestID: c.RequestID, Title: c.Title, Project: c.Project, Instruction: c.Instruction, At: c.At}
				f.transition(now, "scheduled", "scheduled", "Scheduled for "+f.At.Format(time.RFC3339Nano), p.ItemID)
				b.Entries = append(b.Entries, f)
				continue
			}
			f, err := b.target(c.ID, c.Revision)
			if err != nil {
				return err
			}
			if f.RequestID != c.RequestID || f.Title != c.Title || f.Project != c.Project || f.Instruction != c.Instruction || !f.At.Equal(c.PreviousAt) {
				return fmt.Errorf("%w: follow-up %s no longer matches the proposal", ErrFailedPrecondition, c.ID)
			}
			if err := f.reschedule(c.Action, c.At, now, p.ItemID); err != nil {
				return err
			}
		}
	}
	return s.saveFollowUpsLocked(ctx, b)
}

func (f *FollowUp) reschedule(action string, at, now time.Time, itemID string) error {
	if err := f.canReschedule(action, now, itemID != ""); err != nil {
		return err
	}
	if action == "cancel" {
		f.transition(now, "canceled", "canceled", "Canceled", itemID)
		return nil
	}
	if err := followUpTime(at, now); err != nil {
		return err
	}
	text := "Moved from " + f.At.Format(time.RFC3339Nano) + " to " + at.UTC().Format(time.RFC3339Nano)
	f.At = at.UTC()
	f.transition(now, "scheduled", "moved", text, itemID)
	return nil
}

func cleanFollowUpAction(a FollowUpAction) (FollowUpAction, error) {
	if a.Action != "move" && !a.At.IsZero() || a.Action != "ask" && len(a.Choices) != 0 {
		return a, fmt.Errorf("%w: only move takes a time and only ask takes choices", ErrInvalidArgument)
	}
	switch a.Action {
	case "move", "cancel", "run":
		if a.Text != "" {
			return a, fmt.Errorf("%w: %s takes no text", ErrInvalidArgument, a.Action)
		}
	case "deliver", "ask", "answer":
		v, err := cleanText("follow-up text", a.Text, maxDetail)
		if err != nil {
			return a, err
		}
		if v == "" {
			return a, fmt.Errorf("%w: %s requires text", ErrInvalidArgument, a.Action)
		}
		a.Text = v
	default:
		return a, fmt.Errorf("%w: unknown follow-up action %q", ErrInvalidArgument, a.Action)
	}
	a.Choices = slices.Clone(a.Choices)
	seen := make(map[string]bool)
	for i, raw := range a.Choices {
		v, err := cleanText("choice", raw, maxTitle)
		if err != nil {
			return a, err
		}
		if v == "" || strings.ContainsAny(v, "\r\n") || seen[v] {
			return a, fmt.Errorf("%w: give distinct, nonempty choices on one line each", ErrInvalidArgument)
		}
		seen[v], a.Choices[i] = true, v
	}
	return a, nil
}

// ActOnFollowUp applies a receipt from the board. The command registry
// restricts who can invoke each action. The store checks the transition and,
// for a resident response, the actual wake that owns it.
func (s *Store) ActOnFollowUp(ctx context.Context, a FollowUpAction) (FollowUp, error) {
	a, err := cleanFollowUpAction(a)
	if err != nil {
		return FollowUp{}, err
	}
	var observed *followUpRun
	var failure string
	if a.Action == "deliver" || a.Action == "ask" {
		observed, failure = s.observeFollowUpRun(ctx)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.followUpWritableLocked(ctx); err != nil {
		return FollowUp{}, err
	}
	b := s.followUps.book.edit()
	f, err := b.target(a.ID, a.Revision)
	if err != nil {
		return FollowUp{}, err
	}
	now := s.opts.Now().UTC()
	run := s.followUps.run
	switch a.Action {
	case "move", "cancel":
		if err := f.reschedule(a.Action, a.At, now, ""); err != nil {
			return FollowUp{}, err
		}
	case "run", "answer":
		if a.Action == "run" && f.State != "missed" || a.Action == "answer" && f.State != "needs" {
			return FollowUp{}, f.cannot(a.Action)
		}
		if _, err := s.requestLocked(f.RequestID); err != nil {
			return FollowUp{}, err
		}
		res, why := s.canWakeLocked()
		if why != "" {
			return FollowUp{}, refuse.Passing("%w: %s Try again when Ember is ready", ErrFailedPrecondition, why)
		}
		run = newFollowUpRun(res.ID, now)
		if a.Action == "answer" {
			f.transition(now, "running", "answered", a.Text, "")
		} else {
			f.transition(now, "running", "run", "Run now requested", "")
		}
	case "deliver", "ask":
		res, ok := residentOf(s.opts.Threads.Snapshot())
		if f.State != "running" || run == nil || run.itemID == "" || run != observed || failure != "" ||
			!ok || res.State != thread.StateConnected || s.runFailureLocked(run, now) != "" {
			return FollowUp{}, fmt.Errorf("%w: no active wake for follow-up %s at this revision", ErrFailedPrecondition, f.ID)
		}
		if a.Action == "deliver" {
			f.transition(now, "delivered", "delivered", a.Text, "")
			f.Outcome = a.Text
		} else {
			f.transition(now, "needs", "asked", a.Text, "")
			f.Question, f.Choices = a.Text, a.Choices
		}
		if !slices.ContainsFunc(b.Entries, func(f FollowUp) bool { return f.State == "running" }) {
			run = nil
		}
	}
	if err := s.saveFollowUpsLocked(ctx, b); err != nil {
		return FollowUp{}, err
	}
	s.followUps.run = run
	out := *f
	out.Events, out.Choices = slices.Clone(f.Events), slices.Clone(f.Choices)
	return out, nil
}
