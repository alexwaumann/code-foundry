package ember

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/internal/refuse"
)

// The daemon is the only writer. An approval, its removal from the review
// list and every change in it have to be one rename, including across a crash.
const followUpFile = "followups.json"

type followUpBook struct {
	Version   int                `json:"version"`
	Entries   []FollowUp         `json:"entries"`
	Proposals []FollowUpProposal `json:"proposals"`
}

// All fields except the channel are guarded by s.mu. The book is immutable
// once published. Edits copy the affected slices, including nested events.
type followUpStore struct {
	book               followUpBook
	digest             [sha256.Size]byte
	err                error
	unreadable         bool
	unavailableThrough time.Time
	run                *followUpRun
	check              chan struct{}
}

func (s *Store) loadFollowUps() {
	u := &s.followUps
	u.check = make(chan struct{}, 1)
	u.book = followUpBook{Version: 1}
	b, err := os.ReadFile(filepath.Join(s.opts.Dir, followUpFile))
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	var book followUpBook
	if err == nil {
		d := json.NewDecoder(bytes.NewReader(b))
		d.DisallowUnknownFields()
		if err = d.Decode(&book); err == nil && (!json.Valid(b) || !book.valid()) {
			err = errors.New("invalid or unsupported follow-up data")
		}
	}
	if err != nil {
		u.unreadable = true
		u.err = fmt.Errorf("ember: cannot read %s, repair it and restart: %w", followUpFile, err)
		s.log.Error("ember: leaving unreadable follow-ups untouched", "err", u.err)
		return
	}
	u.book, u.digest = book, sha256.Sum256(b)
}

// Never dispatch a partial record or silently drop a change from a proposal.
// A stale proposal is valid data. Its receipts are checked upon approval.
func (b followUpBook) valid() bool {
	if b.Version != 1 {
		return false
	}
	ids := make(map[string]bool)
	for _, f := range b.Entries {
		if f.ID == "" || ids[f.ID] || f.RequestID == "" || f.Title == "" || f.Instruction == "" ||
			f.At.IsZero() || f.CreatedAt.IsZero() || f.UpdatedAt.IsZero() || f.Revision < 1 || f.Revision != len(f.Events) ||
			f.Events[0].ItemID == "" || f.Events[0].Kind != "scheduled" || !f.CreatedAt.Equal(f.Events[0].At) {
			return false
		}
		// In particular, a damaged state must not turn a delivered or
		// canceled entry into another scheduled wake.
		last := f.Events[len(f.Events)-1]
		if !f.UpdatedAt.Equal(last.At) || last.Text == "" || !f.matchesEvent(last) {
			return false
		}
		ids[f.ID] = true
	}
	for _, p := range b.Proposals {
		if p.ID == "" || ids[p.ID] || p.ItemID == "" || p.CreatedAt.IsZero() || len(p.Changes) == 0 {
			return false
		}
		ids[p.ID] = true
		targets := make(map[string]bool)
		for _, c := range p.Changes {
			if c.ID == "" || targets[c.ID] || c.Revision < 1 || c.RequestID == "" || c.Title == "" || c.Instruction == "" ||
				(c.Action == "cancel") != c.At.IsZero() {
				return false
			}
			switch c.Action {
			case "create":
				if ids[c.ID] || c.Revision != 1 || !c.PreviousAt.IsZero() {
					return false
				}
				ids[c.ID] = true
			case "move", "cancel":
				if !ids[c.ID] || c.PreviousAt.IsZero() {
					return false
				}
			default:
				return false
			}
			targets[c.ID] = true
		}
	}
	return true
}

func (f FollowUp) matchesEvent(e FollowUpEvent) bool {
	switch f.State {
	case "scheduled":
		return e.Kind == "scheduled" || e.Kind == "moved"
	case "running":
		return e.Kind == "running" || e.Kind == "run" || e.Kind == "answered"
	case "needs":
		return e.Kind == "asked" && e.Text == f.Question
	case "delivered", "missed":
		return e.Kind == f.State && e.Text == f.Outcome
	case "canceled":
		return e.Kind == "canceled"
	}
	return false
}

func (s *Store) followUpWritableLocked(ctx context.Context) error {
	if s.resetting.Load() {
		return errResetting
	}
	switch {
	case s.ctx.Err() != nil:
		return ErrClosed
	case s.followUps.unreadable:
		return fmt.Errorf("%w: %w", ErrFailedPrecondition, s.followUps.err)
	default:
		return ctx.Err()
	}
}

// Persist before publishing or sending anything. An external change (including
// deletion) must not be overwritten by the next tick. A failed write leaves
// receipts intact and can be retried after the filesystem problem is fixed.
func (s *Store) saveFollowUpsLocked(ctx context.Context, b followUpBook) error {
	if err := s.followUpWritableLocked(ctx); err != nil {
		return err
	}
	u := &s.followUps
	path := filepath.Join(s.opts.Dir, followUpFile)
	prev, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) && u.digest == [sha256.Size]byte{} {
		err = nil
	} else if err == nil && sha256.Sum256(prev) != u.digest {
		err = errors.New("file changed outside the daemon, restart to reload")
	}
	var data []byte
	if err == nil {
		data, err = json.Marshal(b)
	}
	if err == nil {
		data = append(data, '\n')
		err = writeAtomicFile(path, data, true)
	}
	if err != nil {
		u.err = fmt.Errorf("ember: cannot save %s: %w", followUpFile, err)
		s.publishLocked(s.opts.Threads.Snapshot())
		return u.err
	}
	u.book, u.digest, u.err = b, sha256.Sum256(data), nil
	s.publishLocked(s.opts.Threads.Snapshot())
	s.checkFollowUpsSoon()
	return nil
}

func (b followUpBook) edit() followUpBook {
	b.Entries = slices.Clone(b.Entries)
	b.Proposals = slices.Clone(b.Proposals)
	return b
}

func (b followUpBook) target(id string, revision int) (*FollowUp, error) {
	if id == "" || revision < 1 {
		return nil, fmt.Errorf("%w: give the follow-up id and its positive revision", ErrInvalidArgument)
	}
	for i := range b.Entries {
		f := &b.Entries[i]
		if f.ID == id {
			if revision != f.Revision {
				return nil, refuse.Changed("%w: follow-up %s changed, review revision %d", ErrFailedPrecondition, id, f.Revision)
			}
			return f, nil
		}
	}
	return nil, fmt.Errorf("%w: no follow-up %s", ErrNotFound, id)
}

func (f *FollowUp) transition(now time.Time, state, kind, text, itemID string) {
	f.Revision++
	f.State, f.UpdatedAt = state, now
	f.Outcome, f.Question, f.Choices = "", "", nil
	f.Events = append(slices.Clone(f.Events), FollowUpEvent{At: now, Kind: kind, Text: text, ItemID: itemID})
}
