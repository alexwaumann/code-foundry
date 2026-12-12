package ember

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func followUpEnv(t *testing.T) *env {
	t.Helper()
	e := newEnv(t, func(e *env) { e.cfg.Enabled = true })
	e.threads.PutItems(e.resident().ID,
		thread.Item{ID: "request", Kind: thread.KindUserMessage, Text: "Check CI, no merges", CreatedAt: now},
		thread.Item{ID: "intent", Kind: thread.KindUserMessage, Text: "Tomorrow", CreatedAt: now},
		thread.Item{ID: "peer", Kind: thread.KindUserMessage, Text: "Tomorrow", SentBy: "worker"},
		thread.Item{ID: "queued", Kind: thread.KindUserMessage, Text: "Tomorrow", Queued: true},
		thread.Item{ID: "wake", Kind: thread.KindUserMessage, Text: "Tomorrow", Origin: thread.OriginWake})
	if _, err := e.s.RecordRequest(t.Context(), RequestChange{ID: "request", Title: "Check CI"}); err != nil {
		t.Fatal(err)
	}
	return e
}

func createCheck(title string, at time.Time) FollowUpChange {
	return FollowUpChange{Action: "create", RequestID: "request", Title: title, Instruction: "Check if green. Never merge.", Project: "Atlas", At: at}
}

func (e *env) propose(changes ...FollowUpChange) FollowUpProposal {
	e.t.Helper()
	p, err := e.s.ProposeFollowUps(e.t.Context(), "intent", changes)
	if err != nil {
		e.t.Fatal(err)
	}
	return p
}

func (e *env) approve(p FollowUpProposal) []FollowUp {
	e.t.Helper()
	if err := e.s.DecideFollowUps(e.t.Context(), p.ID, true); err != nil {
		e.t.Fatal(err)
	}
	return e.s.Snapshot().FollowUps
}

func (e *env) reopenFollowUps() {
	e.t.Helper()
	e.s.Close()
	s, err := New(e.t.Context(), e.opts)
	if err != nil {
		e.t.Fatal(err)
	}
	e.s = s
	e.t.Cleanup(s.Close)
}

func (e *env) act(f FollowUp, a FollowUpAction) FollowUp {
	e.t.Helper()
	a.ID, a.Revision = f.ID, f.Revision
	got, err := e.s.ActOnFollowUp(e.t.Context(), a)
	if err != nil {
		e.t.Fatal(err)
	}
	if got.Revision != f.Revision+1 || got.ID != f.ID || len(got.Events) != got.Revision {
		e.t.Fatalf("transition %+v -> %+v", f, got)
	}
	return got
}

func TestFollowUpValidation(t *testing.T) {
	t.Parallel()
	e := followUpEnv(t)
	ctx := t.Context()
	c := createCheck("CI", now.Add(time.Hour))
	for _, item := range []string{"peer", "queued", "wake", "unknown", "tent"} {
		if _, err := e.s.ProposeFollowUps(ctx, item, []FollowUpChange{c}); !errors.Is(err, ErrNotFound) {
			t.Errorf("item %s: %v", item, err)
		}
	}
	for name, change := range map[string]func(*FollowUpChange){
		"action":          func(c *FollowUpChange) { c.Action = "update" },
		"id":              func(c *FollowUpChange) { c.ID = "injected" },
		"revision":        func(c *FollowUpChange) { c.Revision = 1 },
		"previous":        func(c *FollowUpChange) { c.PreviousAt = now },
		"title":           func(c *FollowUpChange) { c.Title = "  " },
		"instruction":     func(c *FollowUpChange) { c.Instruction = "" },
		"nul":             func(c *FollowUpChange) { c.Instruction = "text\x00" },
		"too long":        func(c *FollowUpChange) { c.Instruction = strings.Repeat("a", maxDetail+1) },
		"project":         func(c *FollowUpChange) { c.Project = "A\nB" },
		"missing request": func(c *FollowUpChange) { c.RequestID = "intent" },
		"missing time":    func(c *FollowUpChange) { c.At = time.Time{} },
		"past":            func(c *FollowUpChange) { c.At = now },
	} {
		bad := c
		change(&bad)
		if _, err := e.s.ProposeFollowUps(ctx, "intent", []FollowUpChange{c, bad}); err == nil {
			t.Errorf("accepted %s", name)
		}
	}
	if _, err := e.s.ProposeFollowUps(ctx, "intent", nil); !errors.Is(err, ErrInvalidArgument) {
		t.Errorf("empty proposal: %v", err)
	}
	if snap := e.s.Snapshot(); len(snap.FollowUpProposals)+len(snap.FollowUps) != 0 {
		t.Fatal("invalid proposals changed the snapshot")
	}
	p := e.propose(c)
	// The source must still be present when the user approves.
	e.threads.PutItems(e.resident().ID)
	if err := e.s.DecideFollowUps(ctx, p.ID, true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("lost source: %v", err)
	}
	if err := e.s.DecideFollowUps(ctx, p.ID, false); err != nil {
		t.Fatal(err)
	}
}

func TestFollowUpReviewAndReceipts(t *testing.T) {
	t.Parallel()
	e := followUpEnv(t)
	ctx := t.Context()
	at := now.Add(time.Hour)
	changes := []FollowUpChange{createCheck("CI", at), createCheck("Review", at)}
	p := e.propose(changes...)
	before := e.s.Snapshot()
	if len(before.FollowUps) != 0 || len(before.FollowUpProposals) != 1 || p.ID == "" || p.Changes[0].ID == p.Changes[1].ID {
		t.Fatalf("staged %+v", before)
	}
	changes[0].Title, p.Changes[1].Title = "rewritten", "rewritten"
	e.reopenFollowUps()
	fs := e.approve(p)
	if len(fs) != 2 || fs[0].Title != "CI" || fs[1].Title != "Review" || fs[1].ID != p.Changes[1].ID ||
		fs[0].Events[0].ItemID != "intent" || fs[0].RequestID != "request" || fs[0].Revision != 1 || len(before.FollowUpProposals) != 1 {
		t.Fatalf("approved %+v", fs)
	}
	if err := e.s.DecideFollowUps(ctx, p.ID, true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("replay: %v", err)
	}
	move := FollowUpChange{Action: "move", ID: fs[0].ID, Revision: 1, At: at.Add(time.Hour)}
	cancel := FollowUpChange{Action: "cancel", ID: fs[1].ID, Revision: 1}
	for _, bad := range [][]FollowUpChange{{move, move}, {cancel, cancel}, {{Action: "move", ID: move.ID, Revision: 1, At: at, Title: "replace"}}, {{Action: "cancel", ID: move.ID, Revision: 1, At: at}}} {
		if _, err := e.s.ProposeFollowUps(ctx, "intent", bad); !errors.Is(err, ErrInvalidArgument) {
			t.Errorf("changes %+v: %v", bad, err)
		}
	}
	review := e.propose(move, cancel)
	for i, c := range review.Changes {
		f := fs[i]
		if c.Title != f.Title || c.Instruction != f.Instruction || c.Project != f.Project || c.RequestID != f.RequestID || !c.PreviousAt.Equal(f.At) {
			t.Errorf("review missing details: %+v", c)
		}
	}
	moved := e.act(fs[1], FollowUpAction{Action: "move", At: at.Add(2 * time.Hour)})
	e.reopenFollowUps()
	if err := e.s.DecideFollowUps(ctx, review.ID, true); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("stale approval: %v", err)
	}
	if snap := e.s.Snapshot(); !snap.FollowUps[0].At.Equal(at) || len(snap.FollowUpProposals) != 1 || len(fs[1].Events) != 1 {
		t.Fatalf("partial batch: %+v", snap)
	}
	if err := e.s.DecideFollowUps(ctx, review.ID, false); err != nil {
		t.Fatal(err)
	}
	cancel.Revision = moved.Revision
	fresh := e.propose(move, cancel)
	got := e.approve(fresh)
	if fresh.ID == review.ID || got[0].Revision != 2 || !got[0].At.Equal(move.At) || got[1].State != "canceled" || got[0].Events[1].ItemID != "intent" {
		t.Fatalf("move + cancel: %+v", got)
	}
	for _, a := range []FollowUpAction{
		{Action: "cancel", ID: move.ID, Revision: 1}, {Action: "move", ID: move.ID, Revision: 2, At: now},
		{Action: "run", ID: move.ID, Revision: 2}, {Action: "deliver", ID: move.ID, Revision: 2, Text: "pretend"},
		{Action: "cancel", ID: got[1].ID, Revision: got[1].Revision}, {Action: "cancel", ID: move.ID, Revision: 2, Text: "bad"},
	} {
		if _, err := e.s.ActOnFollowUp(ctx, a); err == nil {
			t.Errorf("accepted %+v", a)
		}
	}
	expired := e.propose(FollowUpChange{Action: "cancel", ID: move.ID, Revision: 2}, createCheck("Later", now.Add(time.Minute)))
	e.advance(time.Minute)
	if err := e.s.DecideFollowUps(ctx, expired.ID, true); !errors.Is(err, ErrFailedPrecondition) || !reflect.DeepEqual(got, e.s.Snapshot().FollowUps) {
		t.Fatalf("past due: %v, %+v", err, e.s.Snapshot())
	}
}

func TestFollowUpConcurrentDecisionAndAction(t *testing.T) {
	t.Parallel()
	e := followUpEnv(t)
	p := e.propose(createCheck("CI", now.Add(time.Hour)))
	compete := func(fn func() error, lost error) {
		t.Helper()
		var wg sync.WaitGroup
		errs := make(chan error, 12)
		for range cap(errs) {
			wg.Go(func() { errs <- fn() })
		}
		wg.Wait()
		close(errs)
		applied := 0
		for err := range errs {
			if err == nil {
				applied++
			} else if !errors.Is(err, lost) {
				t.Error(err)
			}
		}
		if applied != 1 {
			t.Fatalf("%d applied", applied)
		}
	}
	ctx := t.Context()
	compete(func() error { return e.s.DecideFollowUps(ctx, p.ID, true) }, ErrNotFound)
	compete(func() error {
		_, err := e.s.ActOnFollowUp(ctx, FollowUpAction{Action: "cancel", ID: p.Changes[0].ID, Revision: 1})
		return err
	}, ErrFailedPrecondition)
	e.reopenFollowUps()
	if fs := e.s.Snapshot().FollowUps; len(fs) != 1 || fs[0].State != "canceled" || fs[0].Revision != 2 {
		t.Fatalf("after concurrent edits: %+v", fs)
	}
}

func TestFollowUpStorage(t *testing.T) {
	t.Parallel()
	e := followUpEnv(t)
	ctx := t.Context()
	p := e.propose(createCheck("CI", now.Add(time.Hour)))
	path := filepath.Join(e.dir, followUpFile)
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("private file: %v, %v", info, err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	write := func(b []byte) {
		t.Helper()
		if err := os.WriteFile(path, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write([]byte("external change"))
	if err := e.s.DecideFollowUps(ctx, p.ID, true); err == nil || e.s.Snapshot().FollowUpError == "" || len(e.s.Snapshot().FollowUps) != 0 {
		t.Fatalf("failed write published a decision: %v", err)
	}
	write(data)
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if err := e.s.DecideFollowUps(canceled, p.ID, true); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled decision: %v", err)
	}
	e.approve(p)
	if e.s.Snapshot().FollowUpError != "" {
		t.Fatal("retry did not clear error")
	}
	e.advance(time.Hour)
	e.s.checkFollowUpsSoon()
	e.awaitWake()
	e.s.Close()
	if _, err := e.s.ActOnFollowUp(ctx, FollowUpAction{ID: p.Changes[0].ID, Revision: 2, Action: "deliver", Text: "late"}); !errors.Is(err, ErrClosed) {
		t.Fatalf("write after close: %v", err)
	}
	for _, bad := range []string{"{", "null", `{"version":99}`, `{"version":1,"entries":[{}]}`, `{"version":1,"unknown":1}`} {
		write([]byte(bad))
		e.reopenFollowUps()
		if e.s.Snapshot().FollowUpError == "" {
			t.Errorf("no warning for %s", bad)
		}
		if _, err := e.s.ProposeFollowUps(ctx, "intent", []FollowUpChange{createCheck("New", now.Add(time.Hour*3))}); !errors.Is(err, ErrFailedPrecondition) {
			t.Errorf("unreadable data: %v", err)
		}
		if got, err := os.ReadFile(path); err != nil || string(got) != bad {
			t.Fatalf("file overwritten: %s %v", got, err)
		}
		e.s.Close()
	}
}

// A running receipt is persisted before dispatch. Wait until the fake has
// accepted the wake and the scheduler has its exact delivery receipt.
func (e *env) awaitWake() thread.Item {
	e.t.Helper()
	var id string
	e.await("wake receipt", func(s *Snapshot) bool {
		e.s.mu.Lock()
		defer e.s.mu.Unlock()
		if r := e.s.followUps.run; r != nil {
			id = r.itemID
		}
		return id != ""
	})
	snap, err := e.threads.Items(e.t.Context(), e.resident().ID)
	if err != nil {
		e.t.Fatal(err)
	}
	i := slices.IndexFunc(snap.Items, func(it thread.Item) bool { return it.ID == id })
	if i < 0 {
		e.t.Fatalf("wake %s missing", id)
	}
	return snap.Items[i]
}
