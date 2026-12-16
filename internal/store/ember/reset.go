package ember

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

type ResetBlocker struct {
	Title    string `json:"title"`
	Detail   string `json:"detail"`
	ThreadID string `json:"threadId"`
}

type ResetReview struct {
	Token     string         `json:"token"`
	ThreadID  string         `json:"threadId"`
	Enabled   bool           `json:"enabled"`
	Memories  int            `json:"memories"`
	Requests  int            `json:"requests"`
	Tasks     int            `json:"tasks"`
	FollowUps int            `json:"followUps"`
	Questions int            `json:"questions"`
	Timers    int            `json:"timers"`
	Proposals int            `json:"proposals"`
	Messages  int            `json:"messages"`
	Blockers  []ResetBlocker `json:"blockers"`
}

type ResetResult struct {
	ThreadID string `json:"threadId"`
	Enabled  bool   `json:"enabled"`
	ResetID  string `json:"resetId"`
	Archived bool   `json:"archived"`
}

var errResetting = fmt.Errorf("%w: Ember is resetting", ErrFailedPrecondition)

type resetReviewProof struct {
	token   string
	digest  [sha256.Size]byte
	expires time.Time
}

func (s *Store) ReviewReset(ctx context.Context) (ResetReview, error) {
	r, _, err := s.reviewOrReset(ctx, "", true)
	return r, err
}

// CountReset is ReviewReset for who only looks: it has no Token, and leaves the one of a
// review that the user has open as it is.
func (s *Store) CountReset(ctx context.Context) (ResetReview, error) {
	r, _, err := s.reviewOrReset(ctx, "", false)
	return r, err
}

func (s *Store) Reset(ctx context.Context, token, confirmation string) (ResetResult, error) {
	if token == "" || confirmation != "RESET" {
		return ResetResult{}, fmt.Errorf("%w: review the reset and type RESET to confirm", ErrInvalidArgument)
	}
	_, result, err := s.reviewOrReset(ctx, token, false)
	return result, err
}

// Do not acquire the thread manager's locks under mu. In particular,
// worker creation can call back into Ember. The resident validates the
// reviewed log under its own locks immediately before the commit point.
//
// Without a token it only reviews, and with prove it gives one for the reset of what it saw.
func (s *Store) reviewOrReset(ctx context.Context, token string, prove bool) (review ResetReview, result ResetResult, err error) {
	s.resetMu.Lock()
	defer s.resetMu.Unlock()
	if s.resetting.Load() {
		return review, result, fmt.Errorf("%w: restart Code Foundry to finish resetting Ember", ErrFailedPrecondition)
	}
	if err = s.lockVersions(ctx); err != nil {
		return
	}
	defer s.unlockVersions()
	s.historyMu.Lock()
	defer s.historyMu.Unlock()
	res, ok := residentOf(s.opts.Threads.Snapshot())
	var items thread.ItemsSnapshot
	var subs []thread.Subscription
	if ok {
		if items, err = s.opts.Threads.Items(ctx, res.ID); err != nil {
			return
		}
		if subs, err = s.opts.Threads.Subscriptions(ctx, res.ID); err != nil {
			return
		}
	}
	s.memMu.Lock()
	defer s.memMu.Unlock()
	memory, err := os.ReadFile(filepath.Join(s.opts.Dir, memoryFile))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return
	}
	// Even a damaged Markdown document can be reset. Count readable entries
	// and bind confirmation to the original bytes, including corrections.
	doc, _ := parseMemory(string(memory))
	rows := transcript(items.Items)
	s.mu.Lock()
	review, err = s.authorizeResetLocked(token, prove, res, items, subs, memory, len(doc.rows), len(rows))
	s.mu.Unlock()
	if err != nil || token == "" {
		return
	}
	pending := resetIntent{ID: rand.Text(), ThreadID: res.ID, Epoch: res.Epoch, At: s.opts.Now().UTC(), Messages: len(rows)}
	committed := false
	defer func() {
		if !committed || err == nil {
			s.resetting.Store(false)
			s.checkFollowUpsSoon()
		} else {
			err = fmt.Errorf("restart Code Foundry to finish resetting Ember: %w", err)
		}
	}()
	prepare := func() error {
		if err := s.prepareReset(pending, rows); err != nil {
			return err
		}
		committed = true
		return nil
	}
	if ok {
		// Now that the gate is closed, disallow a change since the review read.
		var current thread.ItemsSnapshot
		current, err = s.opts.Threads.Items(ctx, res.ID)
		if err != nil {
			return
		}
		if current.ConversationSeq != items.ConversationSeq {
			return review, result, fmt.Errorf("%w: the conversation changed. Review the reset again", ErrFailedPrecondition)
		}
		err = s.opts.Threads.ResetResident(ctx, res.ID, items, s.resetSeed(), prepare)
	} else {
		err = prepare()
	}
	if err != nil {
		return
	}
	if err = s.finishReset(context.WithoutCancel(ctx), pending); err != nil {
		return
	}
	result = ResetResult{ThreadID: res.ID, Enabled: s.opts.Config().Enabled, ResetID: pending.ID, Archived: len(rows) > 0}
	return
}

func (s *Store) authorizeResetLocked(token string, prove bool, res thread.Thread, items thread.ItemsSnapshot, subs []thread.Subscription, memory []byte, memories, messages int) (ResetReview, error) {
	r := ResetReview{Enabled: s.opts.Config().Enabled, ThreadID: res.ID, Memories: memories, Messages: messages,
		Requests: len(s.book), Tasks: len(s.tasks), Timers: len(timersOf(subs)), Proposals: len(s.followUps.book.Proposals), Blockers: []ResetBlocker{}}
	for _, f := range s.followUps.book.Entries {
		switch f.State {
		case "scheduled":
			r.FollowUps++
		case "needs":
			r.Questions++
		}
	}
	if s.consolidating {
		r.Blockers = append(r.Blockers, ResetBlocker{"Saving memory", "Wait for the fresh session to finish.", ""})
	}
	snap := s.opts.Threads.Snapshot()
	for _, t := range snap.Threads {
		resident := t.ID == res.ID
		running, _ := t.AgentsRunning()
		busy := !thread.Meets(thread.CondIdle, t) || t.State == thread.StateClosing || t.PendingRequestID != "" || t.ReseedPending ||
			t.PendingFirst != nil || t.PassedUp > 0 || t.BusyUnderPassUp || t.Retry != nil || t.BackgroundWork() || running > 0
		if resident {
			if busy || t.EffortPending || t.PendingMove != nil || t.PendingWorktreePath != "" || s.followUps.run != nil || len(items.Pending) > 0 || slices.ContainsFunc(items.Items, func(i thread.Item) bool {
				return i.Queued || i.Streaming || i.Tool != nil && i.Tool.Status == thread.ToolRunning
			}) {
				r.Blockers = append(r.Blockers, ResetBlocker{"Ember", "Finish or stop the current work in chat.", t.ID})
			}
			continue
		}
		if !busy {
			continue
		}
		name := t.Name
		linked := res.ID != "" && descends(snap, t.ID, res.ID)
		for _, task := range s.tasks {
			if task.ThreadID != "" && descends(snap, t.ID, task.ThreadID) {
				linked = true
				name = task.Title
				break
			}
		}
		if linked {
			if name == "" {
				name = "Ember worker"
			}
			r.Blockers = append(r.Blockers, ResetBlocker{name, "Finish or stop this work before resetting Ember.", t.ID})
		}
	}
	if token == "" && !prove {
		return r, nil
	}
	// How a subscription's target reads now (a pull request's checks, a thread's status)
	// is not what the reset clears.
	subs = slices.Clone(subs)
	for i := range subs {
		subs[i].SubscriberName, subs[i].TargetName, subs[i].TargetStatus = "", "", ""
	}
	hash := sha256.New()
	if err := json.NewEncoder(hash).Encode([]any{r, s.st.ResetID, res.Epoch, items.ConversationSeq, items.Items, subs, sha256.Sum256(memory), s.book, s.tasks, s.followUps.book}); err != nil {
		return r, err
	}
	digest := [sha256.Size]byte(hash.Sum(nil))
	now := s.opts.Now()
	current := s.review.digest == digest && now.Before(s.review.expires)
	if token == "" {
		if len(r.Blockers) == 0 {
			if !current {
				s.review = resetReviewProof{rand.Text(), digest, now.Add(5 * time.Minute)}
			}
			r.Token = s.review.token
		}
		return r, nil
	}
	if len(r.Blockers) > 0 {
		return r, fmt.Errorf("%w: finish active work before resetting Ember", ErrFailedPrecondition)
	}
	if !current || token != s.review.token {
		return r, fmt.Errorf("%w: Ember changed or the review expired. Review the reset again", ErrFailedPrecondition)
	}
	s.review = resetReviewProof{}
	s.resetting.Store(true)
	return r, nil
}
