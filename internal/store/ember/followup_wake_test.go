package ember

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func (e *env) awaitFollowUpState(state string) FollowUp {
	e.t.Helper()
	return e.await(state, func(s *Snapshot) bool {
		return len(s.FollowUps) != 0 && s.FollowUps[0].State == state
	}).FollowUps[0]
}

func TestFollowUpGroupedWakeAndDecisions(t *testing.T) {
	t.Parallel()
	e := followUpEnv(t)
	ctx := t.Context()
	at := now.Add(time.Hour)
	first := e.approve(e.propose(createCheck("CI", at), createCheck("Review", at), createCheck("Later", at.Add(96*time.Hour))))
	e.advance(time.Hour)
	e.s.checkFollowUpsSoon()
	wake := e.awaitWake()
	fs := e.s.Snapshot().FollowUps
	if fs[0].State != "running" || fs[1].State != "running" || fs[2].State != "scheduled" || first[0].State != "scheduled" || len(e.calls("Send ")) != 1 {
		t.Fatalf("group claim: %+v", fs)
	}
	if wake.Origin != thread.OriginWake || wake.WakeTitle == "" || !json.Valid([]byte(wake.WakeJSON)) || deliveredUser(wake) || strings.Contains(wake.Text, fs[2].ID) {
		t.Fatalf("not a private wake: %+v", wake)
	}
	for _, v := range []string{fs[0].ID, fs[1].ID, `"revision":2`, `"requestId":"request"`, "Never merge", "--action deliver", "--action ask"} {
		if !strings.Contains(wake.Text, v) {
			t.Errorf("missing %q: %s", v, wake.Text)
		}
	}
	for _, a := range []FollowUpAction{
		{Action: "ask", Text: " "}, {Action: "ask", Text: "What?", Choices: []string{"A", " A "}},
		{Action: "ask", Text: "What?", Choices: []string{"  "}}, {Action: "deliver", Text: " "},
		{Action: "deliver", Text: "OK", Choices: []string{"A"}}, {Action: "cancel"}, {Action: "answer", Text: "OK"},
	} {
		a.ID, a.Revision = fs[0].ID, fs[0].Revision
		if _, err := e.s.ActOnFollowUp(ctx, a); err == nil {
			t.Errorf("accepted %+v", a)
		}
	}
	choices := []string{"Yes", "No"}
	q := e.act(fs[0], FollowUpAction{Action: "ask", Text: "Check a second build?", Choices: choices})
	choices[0], q.Choices[1], q.Events[0].Text = "changed", "changed", "changed"
	done := e.act(fs[1], FollowUpAction{Action: "deliver", Text: "No reviews yet."})
	if done.State != "delivered" || done.Outcome != "No reviews yet." || !done.UpdatedAt.Equal(at) {
		t.Fatalf("outcome: %+v", done)
	}
	e.advance(48 * time.Hour)
	e.reopenFollowUps()
	got := e.s.Snapshot().FollowUps
	if got[0].State != "needs" || got[0].Question != q.Question || !slices.Equal(got[0].Choices, []string{"Yes", "No"}) ||
		got[0].Events[0].Text == "changed" || !got[1].UpdatedAt.Equal(at) || got[1].State != "delivered" || len(e.calls("Send ")) != 1 {
		t.Fatalf("after 48 hours: %+v", got)
	}
	for _, a := range []FollowUpAction{{Action: "move", At: at.Add(80 * time.Hour)}, {Action: "run"}, {Action: "deliver", Text: "Never mind"}} {
		a.ID, a.Revision = q.ID, q.Revision
		if _, err := e.s.ActOnFollowUp(ctx, a); !errors.Is(err, ErrFailedPrecondition) {
			t.Errorf("lost decision: %v", err)
		}
	}
	answer := e.act(got[0], FollowUpAction{Action: "answer", Text: "Only the nightly build."})
	second := e.awaitWake()
	if second.ID == wake.ID || !strings.Contains(second.Text, "Only the nightly build.") || !strings.Contains(second.Text, q.Question) ||
		!strings.Contains(second.Text, "Never merge") || !strings.Contains(second.Text, `"revision":4`) || strings.Contains(second.Text, done.ID) || answer.Question != "" {
		t.Fatalf("answer wake: %+v", second)
	}
	if _, err := e.s.ActOnFollowUp(ctx, FollowUpAction{ID: q.ID, Revision: q.Revision, Action: "answer", Text: "again"}); !errors.Is(err, ErrFailedPrecondition) {
		t.Errorf("replayed answer: %v", err)
	}
	askedAgain := e.act(answer, FollowUpAction{Action: "ask", Text: "Which branch?"})
	canceled := e.act(askedAgain, FollowUpAction{Action: "cancel"})
	if canceled.State != "canceled" || len(e.calls("Send ")) != 2 || len(e.s.Snapshot().Timers) != 0 {
		t.Errorf("cancel decision: %+v", canceled)
	}
}

func TestFollowUpMissedAndRetry(t *testing.T) {
	t.Parallel()
	for _, scenario := range []string{"off", "reenabled", "busy", "permission", "sleep", "restart", "interrupted", "send error", "failed start", "dropped", "ended", "stalled"} {
		t.Run(scenario, func(t *testing.T) {
			t.Parallel()
			e := followUpEnv(t)
			ctx := t.Context()
			at := now.Add(time.Minute)
			e.approve(e.propose(createCheck("CI", at)))
			res := e.resident()
			wakes := 0
			switch scenario {
			case "off", "reenabled":
				e.set(func(c *Config) { c.Enabled = false })
			case "busy":
				res.Status = thread.StatusBusy
				e.threads.Put(res)
			case "permission":
				res.PendingRequestID = "prompt"
				e.threads.Put(res)
			case "sleep":
				e.advance(time.Minute)
			case "restart":
				e.s.Close()
			case "send error":
				e.reopenWithFailedSend()
			}
			e.advance(time.Minute)
			switch scenario {
			case "restart":
				e.reopenFollowUps()
			case "reenabled":
				e.set(on)
			}
			e.s.checkFollowUpsSoon()
			switch scenario {
			case "interrupted", "failed start", "dropped", "ended", "stalled":
				w := e.awaitWake()
				wakes = 1
				switch scenario {
				case "interrupted":
					e.reopenFollowUps()
				case "failed start":
					res.State, res.Status = thread.StateDisconnected, thread.StatusError
					e.threads.Put(res)
				case "dropped":
					items, err := e.threads.Items(ctx, res.ID)
					if err != nil {
						t.Fatal(err)
					}
					items.Items[len(items.Items)-1].Unsent = true
					e.threads.PutItems(res.ID, items.Items...)
					e.s.checkFollowUpsSoon()
				case "ended":
					e.threads.AppendItem(res.ID, thread.Item{Kind: thread.KindTurnEnd, ID: "end-" + w.ID})
				case "stalled":
					e.advance(followUpStall + time.Minute)
					e.s.checkFollowUpsSoon()
				}
			}
			missed := e.awaitFollowUpState("missed")
			if missed.Outcome == "" || len(e.calls("Send ")) != wakes || missed.Revision < 2 {
				t.Fatalf("missed: %+v, %d sends", missed, len(e.calls("Send ")))
			}
			if scenario == "off" || scenario == "busy" || scenario == "permission" {
				if _, err := e.s.ActOnFollowUp(ctx, FollowUpAction{Action: "run", ID: missed.ID, Revision: missed.Revision}); !errors.Is(err, ErrFailedPrecondition) {
					t.Fatalf("retry when unavailable: %v", err)
				}
			}
			if scenario == "off" {
				e.set(on)
			}
			res.Status, res.PendingRequestID = thread.StatusIdle, ""
			e.threads.Put(res)
			e.opts.Threads = e.threads
			e.reopenFollowUps()
			if got := e.s.Snapshot().FollowUps[0]; got.State != "missed" || got.Revision != missed.Revision || len(e.calls("Send ")) != wakes {
				t.Fatalf("automatically retried: %+v", got)
			}
			started := e.act(missed, FollowUpAction{Action: "run"})
			e.awaitWake()
			delivered := e.act(started, FollowUpAction{Action: "deliver", Text: "CI green."})
			if delivered.State != "delivered" || len(e.calls("Send ")) != wakes+1 {
				t.Fatalf("after retry: %+v", delivered)
			}
		})
	}
}

type failedFollowUpSender struct{ Threads }

func (failedFollowUpSender) Send(context.Context, string, thread.Message) (thread.Item, error) {
	return thread.Item{}, errors.New("delivery refused")
}

func (e *env) reopenWithFailedSend() {
	e.opts.Threads = failedFollowUpSender{e.threads}
	e.reopenFollowUps()
}

func TestFollowUpFailedClaimDoesNotSend(t *testing.T) {
	t.Parallel()
	e := followUpEnv(t)
	fs := e.approve(e.propose(createCheck("CI", now.Add(time.Hour))))
	path := filepath.Join(e.dir, followUpFile)
	if err := os.Rename(path, path+".saved"); err != nil {
		t.Fatal(err)
	}
	e.advance(time.Hour)
	e.s.checkFollowUpsSoon()
	e.await("write error", func(s *Snapshot) bool { return s.FollowUpError != "" })
	if got := e.s.Snapshot().FollowUps[0]; got.Revision != fs[0].Revision || len(e.calls("Send ")) != 0 {
		t.Fatalf("claim escaped: %+v", got)
	}
	if err := os.Rename(path+".saved", path); err != nil {
		t.Fatal(err)
	}
	e.s.checkFollowUpsSoon()
	missed := e.awaitFollowUpState("missed")
	if len(e.calls("Send ")) != 0 || e.s.Snapshot().FollowUpError != "" {
		t.Fatal("auto-ran a recovered claim")
	}
	moved := e.act(missed, FollowUpAction{Action: "move", At: e.clock().Add(time.Hour)})
	if moved.State != "scheduled" || moved.Outcome != "" {
		t.Fatalf("move after miss: %+v", moved)
	}
}

func TestFollowUpUnfinishedGroup(t *testing.T) {
	t.Parallel()
	e := followUpEnv(t)
	at := now.Add(time.Minute)
	e.approve(e.propose(createCheck("CI", at), createCheck("Review", at)))
	e.advance(time.Minute)
	e.s.checkFollowUpsSoon()
	w := e.awaitWake()
	fs := e.s.Snapshot().FollowUps
	e.act(fs[1], FollowUpAction{Action: "deliver", Text: "OK"})
	res := e.resident()
	res.HandledThrough = w.Ordinal
	e.threads.Put(res)
	e.awaitFollowUpState("missed")
	if e.s.Snapshot().FollowUps[1].State != "delivered" {
		t.Fatal("overwrote a completed member")
	}
}

// An unclaimed schedule is still the user's to cancel. An old proposal
// cannot be approved after the deadline even if a disk error delayed the
// scheduler's claim.
func TestFollowUpDeadlineRace(t *testing.T) {
	t.Parallel()
	for _, action := range []string{"cancel", "move"} {
		for _, source := range []string{"", "intent"} {
			f := FollowUp{ID: "fu-1", At: now, State: "scheduled", Revision: 1}
			at := time.Time{}
			if action == "move" {
				at = now.Add(time.Hour)
			}
			err := f.reschedule(action, at, now, source)
			if source == "" && (err != nil || f.Revision != 2) || source != "" && (!errors.Is(err, ErrFailedPrecondition) || f.Revision != 1) {
				t.Errorf("action %s, source %q: %+v, %v", action, source, f, err)
			}
		}
	}
}

func TestFollowUpGuardDuringStart(t *testing.T) {
	t.Parallel()
	e := followUpEnv(t)
	e.approve(e.propose(createCheck("CI", now.Add(time.Hour))))
	e.advance(time.Hour)
	e.s.checkFollowUpsSoon()
	e.awaitWake()
	e.s.mu.Lock()
	r := e.s.followUps.run
	e.s.mu.Unlock()
	msg, err := e.s.followUpWake(r, e.s.Snapshot().FollowUps)
	if err != nil || msg.WakeGuard() != nil {
		t.Fatalf("fresh guard: %v", err)
	}
	e.set(func(c *Config) { c.Enabled = false })
	e.await("resident stopped", func(*Snapshot) bool { return e.resident().State == thread.StateDisconnected })
	e.set(on)
	if err := msg.WakeGuard(); !errors.Is(err, thread.ErrFailedPrecondition) {
		t.Fatalf("enable revived expired wake: %v", err)
	}
	missed := e.awaitFollowUpState("missed")
	e.act(missed, FollowUpAction{Action: "run"})
	e.awaitWake()
	if err := msg.WakeGuard(); !errors.Is(err, thread.ErrFailedPrecondition) {
		t.Fatalf("retry revived old wake: %v", err)
	}
}
