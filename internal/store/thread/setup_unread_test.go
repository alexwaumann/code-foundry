package thread

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

// askerAndSetup is a connected thread of the user's, and a thread held in its setup.
func askerAndSetup(t *testing.T, mutate ...func(*Options)) (e *env, rr *recordingProjects, asker, target Thread, release func()) {
	t.Helper()
	e, rr = newWorktreeEnv(t, nil, append([]func(*Options){func(o *Options) { o.WakeBatch = -1 }}, mutate...)...)
	asker = e.connected(CreateOptions{ProjectID: "r1", Name: "asker"})
	target, release = inSetup(t, e, rr, CreateOptions{InitialPrompt: "first", Name: "target"})
	return e, rr, asker, target, release
}

// failCreate makes the setups held at their fetch fail once released.
func (p *recordingProjects) failCreate(why string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.err = errors.New(why)
}

// A message from another thread to one in setup returns at once, its bookkeeping done:
// the sender's note, and the wake for a wanted reply. It used to wait for the setup's end
// (and, past the caller's deadline, to lose the note).
func TestSendFromAThreadDuringSetupReturnsAtOnce(t *testing.T) {
	t.Parallel()
	for _, reply := range []Reply{ReplyWanted, ReplyNone} {
		t.Run(string(reply), func(t *testing.T) {
			t.Parallel()
			e, _, asker, target, release := askerAndSetup(t)
			sent := make(chan Item, 1)
			go func() {
				it, err := e.m.Send(e.ctx(), target.ID, Message{Text: "second", ByThreadID: asker.ID, Reply: reply})
				if err != nil {
					t.Error(err)
				}
				sent <- it
			}()
			it := waitChan(t, sent, "the send to return while the setup is held")
			if got, _ := e.m.Get(e.ctx(), target.ID); !got.SettingUp() || !it.Queued {
				t.Fatalf("the setup went on (phase %v), or the message is not queued: %+v", got.Setup.Phase, it)
			}
			if n := sentNotes(e.items(asker.ID).Items); len(n) != 1 || n[0].Sent.ItemID != it.ID {
				t.Errorf("the sender's notes = %+v", n)
			}
			want := 0
			if reply == ReplyWanted {
				want = 1
			}
			if w := e.replyWaits(asker.ID); len(w) != want {
				t.Errorf("reply-waits = %+v, want %d", w, want)
			}
			release()
			e.waitFor(target.ID, "the message to go out", func(s Thread) bool { return s.Setup.Phase == SetupDone && len(s.Setup.Queued) == 0 })
		})
	}
}

// The bookkeeping is the store's, not the caller's: a caller that gave up right after its
// message was taken still gets its note and its wake.
func TestSendBookkeepingOutlivesItsCaller(t *testing.T) {
	t.Parallel()
	e, _, asker, target, _ := askerAndSetup(t)
	ctx, cancel := context.WithCancel(e.ctx())
	cancel()
	msg := Message{Text: "second", ByThreadID: asker.ID, Reply: ReplyWanted}
	for range 20 { // a dead ctx races a runner ready to take the note
		it, err := e.m.send(e.ctx(), target.ID, msg)
		if err != nil {
			t.Fatal(err)
		}
		e.m.afterSend(ctx, target.ID, msg, it)
	}
	if n := sentNotes(e.items(asker.ID).Items); len(n) != 20 {
		t.Errorf("%d notes, want 20", len(n))
	}
	if w := e.replyWaits(asker.ID); len(w) != 1 {
		t.Errorf("reply-waits = %+v", w)
	}
}

// Claude gets a message sent during the setup as it gets any other: told which thread it
// is from and whether an answer is wanted.
func TestSendDuringSetupSaysWhoSentIt(t *testing.T) {
	t.Parallel()
	e, _, asker, target, release := askerAndSetup(t)
	e.send(asker.ID, target.ID, "which port?", ReplyWanted)
	release()
	got := e.waitUserText("[code-foundry] From thread ")
	if want := fromNote(RelationOther, wakeWho(asker), asker.ID, ReplyWanted) + "\n\nwhich port?"; got != want {
		t.Errorf("Claude got:\n%s\nwant:\n%s", got, want)
	}
}

// However a setup ends before the message was read, its sender is woken once and told.
func TestSenderLearnsTheSetupEnded(t *testing.T) {
	t.Parallel()
	ends := []struct {
		name string
		end  func(e *env, rr *recordingProjects, id string, release func())
		want string // in the wake's title
		// waits: the message stays queued, so a wanted reply is still waited for.
		waits bool
	}{
		{"failed", func(_ *env, rr *recordingProjects, _ string, release func()) {
			rr.failCreate("git says no")
			release()
		}, "setup failed: create worktree chore/named-first in repo: git says no. It has not read your message", true},
		{"cancelled", func(e *env, _ *recordingProjects, id string, _ func()) {
			if _, _, err := e.m.CancelSetup(e.ctx(), id); err != nil {
				e.t.Fatal(err)
			}
		}, "setup cancelled", true},
		{"archived", func(e *env, _ *recordingProjects, id string, _ func()) { e.archive(id) }, "was archived before it", false},
		{"removed", func(e *env, _ *recordingProjects, id string, _ func()) {
			if err := e.m.Remove(e.ctx(), id); err != nil {
				e.t.Fatal(err)
			}
		}, "was removed", false},
		{"restarted", func(e *env, _ *recordingProjects, _ string, _ func()) {
			e.restart()
			e.m.DeliverRestartWakes()
		}, "setup failed: " + SetupRestarted, true},
	}
	for _, tt := range ends {
		for _, reply := range []Reply{ReplyWanted, ReplyNone} {
			t.Run(tt.name+"/"+string(reply), func(t *testing.T) {
				t.Parallel()
				e, rr, asker, target, release := askerAndSetup(t)
				e.send(asker.ID, target.ID, "second", reply)
				tt.end(e, rr, target.ID, release)
				items := e.waitItems(asker.ID, "the wake", func(items []Item) bool { return len(wakes(items)) > 0 })
				if w := wakes(items)[0]; !strings.Contains(w.WakeTitle, tt.want) || !strings.Contains(w.WakeTitle, target.ID) {
					t.Errorf("wake = %q, want %q", w.WakeTitle, tt.want)
				}
				if tt.waits && !strings.Contains(wakes(items)[0].Text, "It has not read your message") {
					t.Errorf("the wake does not say the message was not read:\n%s", wakes(items)[0].Text)
				}
				time.Sleep(settle)
				if n := len(wakes(e.items(asker.ID).Items)); n != 1 {
					t.Errorf("%d wakes, want 1", n)
				}
				want := 0
				if tt.waits && reply == ReplyWanted {
					want = 1
				}
				if w := e.replyWaits(asker.ID); len(w) != want {
					t.Errorf("reply-waits = %+v, want %d", w, want)
				}
			})
		}
	}
}

// A discarded setup takes the messages it held with it: their senders are told, whatever
// they were told when it failed.
func TestSenderLearnsTheSetupWasDiscarded(t *testing.T) {
	t.Parallel()
	for _, reply := range []Reply{ReplyWanted, ReplyNone} {
		t.Run(string(reply), func(t *testing.T) {
			t.Parallel()
			e, rr, asker, target, release := askerAndSetup(t)
			e.send(asker.ID, target.ID, "second", reply)
			rr.failCreate("git says no")
			release()
			e.waitItems(asker.ID, "the failure's wake", func(items []Item) bool { return len(wakes(items)) == 1 })
			if _, err := e.m.DiscardSetup(e.ctx(), target.ID); err != nil {
				t.Fatal(err)
			}
			items := e.waitItems(asker.ID, "the discard's wake", func(items []Item) bool { return len(wakes(items)) == 2 })
			if w := wakes(items)[1]; !strings.Contains(w.WakeTitle, "was removed") {
				t.Errorf("wake = %q", w.WakeTitle)
			}
			if w := e.subsOf(asker.ID); len(w) != 0 {
				t.Errorf("subscriptions = %+v", w)
			}
		})
	}
}

// A setup tried again delivers the message once, and the wanted reply's wake still comes:
// after a failure in this run of the daemon, and after a restart.
func TestWantedReplySurvivesARetriedSetup(t *testing.T) {
	t.Parallel()
	for _, restart := range []bool{false, true} {
		t.Run(map[bool]string{false: "failed", true: "restarted"}[restart], func(t *testing.T) {
			t.Parallel()
			e, rr, asker, target, release := askerAndSetup(t)
			ask := e.send(asker.ID, target.ID, "which port?", ReplyWanted)
			if restart {
				e.restart()
				e.m.DeliverRestartWakes()
			} else {
				rr.failCreate("git says no")
				release()
			}
			e.waitItems(asker.ID, "the failure's wake", func(items []Item) bool { return len(wakes(items)) == 1 })
			rr.mu.Lock()
			rr.err, rr.OnFetch = nil, nil
			rr.mu.Unlock()
			if _, err := e.m.RetrySetup(e.ctx(), target.ID); err != nil {
				t.Fatal(err)
			}
			e.waitUserText("[code-foundry] From thread ")
			r := e.replyWait(asker.ID)
			if r == nil || r.through != ask.Ordinal {
				t.Fatalf("the reply-wait is gone, or not armed with message #%d: %+v", ask.Ordinal, r)
			}
			// The fake ends one turn, the first prompt's: that is not the message's.
			e.waitItems(target.ID, "the first turn", hasTurnEnd)
			time.Sleep(settle)
			if n := len(wakes(e.items(asker.ID).Items)); n != 1 {
				t.Errorf("%d wakes: the first prompt's turn counted as the message's", n)
			}
			n := 0
			for _, text := range e.sentTexts() {
				if strings.HasSuffix(text, "which port?") {
					n++
				}
			}
			if n != 1 {
				t.Errorf("the message went out %d times", n)
			}
		})
	}
}

// replyWait is id's only reply-wait as the store holds it; nil without one.
func (e *env) replyWait(id string) *subRec {
	e.m.mu.Lock()
	defer e.m.mu.Unlock()
	e.m.subs.mu.Lock()
	defer e.m.subs.mu.Unlock()
	for _, r := range e.m.subs.byID {
		if r.s.SubscriberID == id && r.s.ReplyWait() {
			c := *r
			return &c
		}
	}
	return nil
}

// One wake for a sender however many messages waited, and none for a thread that stopped
// the setup itself or is put away with it.
func TestUnreadWakeGoesOncePerSender(t *testing.T) {
	t.Parallel()
	e, rr, asker, target, release := askerAndSetup(t)
	other := e.connected(CreateOptions{ProjectID: "r1", Name: "other"})
	gone := e.connected(CreateOptions{ProjectID: "r1", Name: "gone"})
	for _, by := range []string{asker.ID, asker.ID, other.ID, gone.ID} {
		e.send(by, target.ID, "note", ReplyNone)
	}
	if _, err := e.m.Send(e.ctx(), target.ID, Message{Text: "the user's"}); err != nil {
		t.Fatal(err)
	}
	e.archive(gone.ID)
	rr.failCreate("git says no")
	release()
	for id, want := range map[string]string{asker.ID: "It has not read your 2 messages", other.ID: "It has not read your message"} {
		items := e.waitItems(id, "the wake", func(items []Item) bool { return len(wakes(items)) == 1 })
		if !strings.Contains(wakes(items)[0].Text, want) {
			t.Errorf("wake lacks %q:\n%s", want, wakes(items)[0].Text)
		}
	}
	time.Sleep(settle)
	for _, id := range []string{asker.ID, other.ID} {
		if n := len(wakes(e.items(id).Items)); n != 1 {
			t.Errorf("%s: %d wakes, want 1", id, n)
		}
	}
	if n := len(wakes(e.items(gone.ID).Items)); n != 0 {
		t.Errorf("an archived sender got %d wakes", n)
	}
	if s, _ := e.m.Get(e.ctx(), gone.ID); s.ArchivedAt.IsZero() {
		t.Error("the wake unarchived its sender")
	}
}

// A thread that archives the one it wrote to knows: no wake about its own act.
func TestNoUnreadWakeForTheArchiver(t *testing.T) {
	t.Parallel()
	e, _, asker, target, _ := askerAndSetup(t)
	e.send(asker.ID, target.ID, "note", ReplyNone)
	if _, err := e.m.Archive(AskedBy(e.ctx(), asker.ID), target.ID, true); err != nil {
		t.Fatal(err)
	}
	time.Sleep(settle)
	if w := wakes(e.items(asker.ID).Items); len(w) != 0 {
		t.Errorf("wakes = %+v", w)
	}
}

// A daemon's note goes to a thread in setup at once too (AddNote, the notes of a sender).
func TestNoteDuringSetup(t *testing.T) {
	t.Parallel()
	e, _, _, target, _ := askerAndSetup(t)
	done := make(chan error, 1)
	go func() { _, err := e.m.AddNote(e.ctx(), target.ID, "hello"); done <- err }()
	if err := waitChan(t, done, "the note during the setup"); err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(e.items(target.ID).Items, func(it Item) bool { return it.Kind == KindNote && it.Text == "hello" }) {
		t.Error("no note")
	}
}

// A subscription armed with the message (a lead's reply-wait on its own worker, a pr.task
// forward's settled one) is the one wake of a setup that failed, and stays for the turn.
func TestArmedSubscriptionHearsTheSetupFail(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		send func(e *env, lead, worker string)
	}{
		{"a wanted reply from its worker", func(e *env, lead, worker string) { e.send(lead, worker, "which port?", ReplyWanted) }},
		{"a forwarded task", func(e *env, lead, worker string) {
			o := SubscribeOptions{SubscriberID: lead, TargetThreadID: worker, Condition: CondSettled, BeforeSend: true}
			if _, err := e.m.Subscribe(e.ctx(), o); err != nil {
				e.t.Fatal(err)
			}
			it := e.send(lead, worker, "fix it", ReplyNone)
			o.BeforeSend, o.AfterOrdinal = false, it.Ordinal
			if _, err := e.m.Subscribe(e.ctx(), o); err != nil {
				e.t.Fatal(err)
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e, rr := newWorktreeEnv(t, nil, func(o *Options) { o.WakeBatch = -1 })
			lead := e.connected(CreateOptions{ProjectID: "r1", Name: "lead"})
			worker, release := inSetup(t, e, rr, CreateOptions{InitialPrompt: "first", Name: "worker", CreatedBy: lead.ID})
			tt.send(e, lead.ID, worker.ID)
			rr.failCreate("git says no")
			release()
			items := e.waitItems(lead.ID, "the wake", func(items []Item) bool { return len(wakes(items)) == 1 })
			if w := wakes(items)[0]; !strings.Contains(w.WakeTitle, "It has not read your message") || !strings.Contains(w.WakeJSON, `"subscription_id": "sub-`) {
				t.Errorf("wake = %q\n%s", w.WakeTitle, w.WakeJSON)
			}
			time.Sleep(settle)
			if n := len(wakes(e.items(lead.ID).Items)); n != 1 {
				t.Errorf("%d wakes, want 1", n)
			}
			if subs := e.subsOf(lead.ID); len(subs) != 1 || subs[0].TargetID != worker.ID {
				t.Errorf("subscriptions = %+v, want the armed one kept", subs)
			}
		})
	}
}
