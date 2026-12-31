package ember

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

func (e *env) reviewReset() ResetReview {
	e.t.Helper()
	r, err := e.s.ReviewReset(e.t.Context())
	if err != nil {
		e.t.Fatal(err)
	}
	return r
}

func (e *env) resetEmber(r ResetReview) ResetResult {
	e.t.Helper()
	if len(r.Blockers) != 0 || r.Token == "" {
		e.t.Fatalf("blocked: %+v", r)
	}
	result, err := e.s.Reset(e.t.Context(), r.Token, "RESET")
	if err != nil {
		e.t.Fatal(err)
	}
	return result
}

func TestResetPrivateHistory(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	e := followUpEnv(t)
	res := e.resident()
	e.approve(e.propose(createCheck("Check CI", now.Add(time.Hour))))
	e.propose(createCheck("Second check", now.Add(2*time.Hour)))
	if r := e.reviewReset(); len(r.Blockers) == 0 || r.Token != "" {
		t.Fatal("queued message did not prevent reset")
	}
	e.threads.PutItems(res.ID, thread.Item{ID: "request", Kind: thread.KindUserMessage, CreatedAt: now, Text: "Check CI, no merges"},
		thread.Item{ID: "intent", Kind: thread.KindUserMessage, CreatedAt: now, Text: "Tomorrow"},
		thread.Item{Kind: thread.KindAssistantText, Text: "Consider options", CreatedAt: now},
		thread.Item{Kind: thread.KindToolCall, CreatedAt: now},
		thread.Item{Kind: thread.KindAssistantText, Text: "I'll check tomorrow", CreatedAt: now},
		thread.Item{Kind: thread.KindTurnEnd, CreatedAt: now})
	worker, err := e.threads.Create(ctx, thread.CreateOptions{Name: "Keep this worker"})
	if err != nil {
		t.Fatal(err)
	}
	worker.State, worker.Status = thread.StateDisconnected, thread.StatusIdle
	e.threads.Put(worker)
	if _, err := e.s.AddTask(ctx, NewTask{Title: "Check CI", ThreadID: worker.ID, State: StateDone}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Remember("Prefer deep purple"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{res.ID, worker.ID} {
		if _, err := e.threads.Subscribe(ctx, thread.SubscribeOptions{SubscriberID: id, TargetEvery: time.Hour}); err != nil {
			t.Fatal(err)
		}
	}
	for _, path := range []string{soulFile, "a-user-file", filepath.Join(consolDir, "notes.md"), filepath.Join(consolDir, "20261201T042515Z-input.md")} {
		if err := os.WriteFile(filepath.Join(e.dir, path), []byte("custom text"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	review := e.reviewReset()
	if review.Timers != 1 || review.Tasks != 1 || review.FollowUps != 1 || review.Proposals != 1 || review.Requests != 1 || review.Memories != 1 || review.Messages != 3 {
		t.Fatalf("review: %+v", review)
	}
	result := e.resetEmber(review)
	if !result.Enabled || result.ThreadID != res.ID || result.ResetID == "" {
		t.Fatal(result)
	}
	for i := 0; i < 2; i++ {
		snap := e.s.Snapshot()
		if snap.ResetID != result.ResetID || len(snap.Tasks)+len(snap.Requests)+len(snap.Timers)+len(snap.FollowUps)+len(snap.FollowUpProposals) != 0 {
			t.Fatalf("board after reset: %+v", snap)
		}
		if fresh := e.resident(); fresh.ID != res.ID || fresh.Epoch != res.Epoch+1 || !fresh.FreshStart || strings.Contains(fresh.SeedPrefix, "deep purple") || strings.Contains(fresh.SeedPrefix, "no merges") || !strings.Contains(fresh.SystemPromptAppend, "custom text") {
			t.Fatal("unexpected fresh seed")
		}
		if _, err := e.s.Recall(ctx, "request"); !errors.Is(err, ErrNotFound) {
			t.Errorf("old message recalled: %v", err)
		}
		if mem, err := e.s.MemoryEntries(); err != nil || len(mem) != 0 {
			t.Fatal(mem, err)
		}
		for _, path := range []string{requestsFile, followUpFile, versionsFile, filepath.Join(consolDir, "20261201T042515Z-input.md")} {
			if _, err := os.Stat(filepath.Join(e.dir, path)); !errors.Is(err, os.ErrNotExist) {
				t.Errorf("%s still present", path)
			}
		}
		for _, path := range []string{soulFile, "a-user-file", filepath.Join(consolDir, "notes.md")} {
			if e.s.readFile(path) != "custom text" {
				t.Errorf("lost %s", path)
			}
		}
		if subs, err := e.threads.Subscriptions(ctx, worker.ID); err != nil || len(subs) != 1 {
			t.Fatal("worker or timer changed", err)
		}
		// The chat goes too, and no copy of it stays.
		if items, err := e.threads.Items(ctx, res.ID); err != nil || len(items.Items) != 0 {
			t.Fatal("chat kept", items.Items, err)
		}
		if _, err := os.Stat(e.s.resetDir()); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("reset folder kept: %v", err)
		}
		if i == 0 {
			e.reopenFollowUps()
		}
	}
}

func TestResetReviewStaleAndBlocked(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(on)
	ctx := t.Context()
	res := e.resident()
	r := e.reviewReset()
	for _, phrase := range []string{"reset", "RESET ", ""} {
		if _, err := e.s.Reset(ctx, r.Token, phrase); !errors.Is(err, ErrInvalidArgument) {
			t.Fatal(err)
		}
	}
	reject := func() {
		t.Helper()
		if _, err := e.s.Reset(ctx, r.Token, "RESET"); !errors.Is(err, ErrFailedPrecondition) {
			t.Fatal(err)
		}
	}
	e.advance(6 * time.Minute)
	reject()
	r = e.reviewReset()
	if _, err := e.s.Remember("Do not lose me"); err != nil {
		t.Fatal(err)
	}
	reject()
	r = e.reviewReset()
	e.threads.PutItems(res.ID, thread.Item{ID: "new", Kind: thread.KindUserMessage, Text: "new message", CreatedAt: now})
	reject()
	r = e.reviewReset()
	e.threads.Put(thread.Thread{ID: "child", CreatedBy: res.ID, Name: "Running work", Status: thread.StatusBusy, State: thread.StateConnected})
	reject()
	if current := e.reviewReset(); len(current.Blockers) != 1 || current.Blockers[0].ThreadID != "child" {
		t.Fatal(current)
	}
	if len(e.calls("ResetResident")) != 0 || !strings.Contains(e.s.readFile(memoryFile), "Do not lose me") {
		t.Fatal("refusal changed state")
	}
}

// landing is the fake thread store with something arriving while a reset reads it.
type landing struct {
	*threadtest.Fake
	// onRead runs before read n of the resident's conversation (from 1).
	onRead func(n int)
	reads  int
}

func (l *landing) Items(ctx context.Context, id string) (thread.ItemsSnapshot, error) {
	if l.onRead != nil {
		l.reads++
		l.onRead(l.reads)
	}
	return l.Fake.Items(ctx, id)
}

// Between the review and the reset's end Claude may answer an MCP check, or list its slash
// commands, and a watched thread may change its status: none of it is what was reviewed. A
// message is, also one arriving together with such an answer.
func TestResetAfterBookkeeping(t *testing.T) {
	t.Parallel()
	mcp := func(e *env, id string) { e.threads.PutMcp(id, &thread.McpStatus{CheckedAt: now}) }
	message := func(e *env, id string) {
		e.threads.AppendItem(id, thread.Item{ID: "new", Kind: thread.KindUserMessage, Text: "one more thing"})
	}
	for _, tc := range []struct {
		name string
		land func(e *env, id string)
		// read is the read of the conversation, while resetting, that it arrives before: 1
		// is the comparison with the review, 2 the one after the gate closed.
		read   int
		refuse string
	}{
		{name: "MCP answer after the review", read: 1, land: mcp},
		{name: "MCP answer during the reset", read: 2, land: mcp},
		{name: "slash commands", read: 2, land: func(e *env, id string) {
			e.threads.PutSlashCommands(id, []thread.SlashCommand{{Name: "compact"}})
		}},
		{name: "watched thread's status", read: 1, land: func(e *env, _ string) {
			e.threads.Put(thread.Thread{ID: "watched", Name: "renamed", Status: thread.StatusNeedsAttention, State: thread.StateConnected})
		}},
		{name: "message with an MCP answer after the review", read: 1, refuse: "Ember changed",
			land: func(e *env, id string) { mcp(e, id); message(e, id) }},
		{name: "message with an MCP answer during the reset", read: 2, refuse: "the conversation changed",
			land: func(e *env, id string) { message(e, id); mcp(e, id) }},
		{name: "new subscription", read: 1, refuse: "Ember changed", land: func(e *env, id string) {
			e.threads.PutSubscription(thread.Subscription{ID: "sub-2", SubscriberID: id, TargetKind: thread.TargetThread, TargetID: "watched"})
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var threads *landing
			e := newEnv(t, func(e *env) {
				threads = &landing{Fake: e.threads}
				e.opts.Threads = threads
			})
			e.set(on)
			id := e.resident().ID
			e.threads.PutItems(id, thread.Item{ID: "old", Kind: thread.KindUserMessage, Text: "old words", CreatedAt: now})
			e.threads.Put(thread.Thread{ID: "watched", Name: "watched", Status: thread.StatusIdle, State: thread.StateConnected})
			e.threads.PutSubscription(thread.Subscription{ID: "sub-1", SubscriberID: id, TargetKind: thread.TargetThread, TargetID: "watched"})
			review := e.reviewReset()
			threads.onRead = func(n int) {
				if n == tc.read {
					tc.land(e, id)
				}
			}
			_, err := e.s.Reset(t.Context(), review.Token, "RESET")
			threads.onRead = nil
			left, itemsErr := e.threads.Items(t.Context(), id)
			if itemsErr != nil {
				t.Fatal(itemsErr)
			}
			if tc.refuse == "" {
				if err != nil || len(left.Items) != 0 {
					t.Fatalf("reset = %v, %d messages left", err, len(left.Items))
				}
				return
			}
			if !errors.Is(err, ErrFailedPrecondition) || !strings.Contains(err.Error(), tc.refuse) || len(left.Items) == 0 || len(e.calls("ResetResident")) != 0 {
				t.Fatalf("reset = %v, %d messages left, %q", err, len(left.Items), e.calls("ResetResident"))
			}
		})
	}
}

func TestResetOff(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	if _, err := e.s.Remember("Saved before enabling"); err != nil {
		t.Fatal(err)
	}
	r := e.reviewReset()
	if first := e.resetEmber(r); first.Enabled || first.ThreadID != "" {
		t.Fatal(first)
	}
	if _, err := e.s.Reset(t.Context(), r.Token, "RESET"); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatal("review reused")
	}
}

// earlierChat writes a chat as earlier versions kept it at a reset.
func (e *env) earlierChat(id string) string {
	e.t.Helper()
	if err := os.MkdirAll(e.s.resetDir(), 0700); err != nil {
		e.t.Fatal(err)
	}
	path := filepath.Join(e.s.resetDir(), id+".jsonl")
	if err := os.WriteFile(path, []byte(`{"id":"`+id+`","atMs":1,"messages":1}`+"\n"+`{"atMs":1,"user":true,"text":"before"}`+"\n"), 0600); err != nil {
		e.t.Fatal(err)
	}
	return path
}

// An update leaves the chats that earlier versions kept. The next reset's review counts them,
// and the reset deletes them with the rest.
func TestResetDeletesEarlierChats(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(on)
	e.threads.PutItems(e.resident().ID, thread.Item{ID: "now", Kind: thread.KindUserMessage, Text: "now", CreatedAt: now})
	if r := e.reviewReset(); r.EarlierChats != 0 {
		t.Fatal(r)
	}
	e.earlierChat(rand.Text())
	e.earlierChat(rand.Text())
	r := e.reviewReset()
	if r.EarlierChats != 2 || r.Messages != 1 {
		t.Fatal(r)
	}
	// A chat kept since the review is not what was asked about.
	e.earlierChat(rand.Text())
	if _, err := e.s.Reset(t.Context(), r.Token, "RESET"); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatal(err)
	}
	e.resetEmber(e.reviewReset())
	if _, err := os.Stat(e.s.resetDir()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("earlier chats kept: %v", err)
	}
	if r := e.reviewReset(); r.EarlierChats != 0 || r.Messages != 0 {
		t.Fatal(r)
	}
}

func TestResumeResetBeforeAndAfterResidentCommit(t *testing.T) {
	for _, applied := range []bool{false, true} {
		t.Run(fmt.Sprint(applied), func(t *testing.T) {
			e := newEnv(t)
			e.set(on)
			res := e.resident()
			e.threads.PutItems(res.ID, thread.Item{ID: "old", Kind: thread.KindUserMessage, Text: "old words", CreatedAt: now})
			if _, err := e.s.Remember("forget this"); err != nil {
				t.Fatal(err)
			}
			earlier := e.earlierChat(rand.Text())
			p := resetIntent{ID: rand.Text(), ThreadID: res.ID, At: now, Epoch: res.Epoch, Messages: 1}
			items, err := e.threads.Items(t.Context(), res.ID)
			if err != nil {
				t.Fatal(err)
			}
			if err := e.s.prepareReset(p, transcript(items.Items)); err != nil {
				t.Fatal(err)
			}
			// An earlier version's intent comes with the chat it was keeping.
			if err := os.WriteFile(filepath.Join(e.s.resetDir(), p.ID+".pending"), []byte("kept"), 0600); err != nil {
				t.Fatal(err)
			}
			if applied {
				if err := e.threads.ResetResident(t.Context(), res.ID, items, e.s.resetSeed(), func() error { return nil }); err != nil {
					t.Fatal(err)
				}
			}
			e.reopenFollowUps()
			if r := e.reviewReset(); r.Messages != 0 || r.Memories != 0 || e.s.Snapshot().ResetID != p.ID || e.resident().Epoch != res.Epoch+1 {
				t.Fatal(r)
			}
			if _, err := os.Stat(earlier); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("earlier chat kept", err)
			}
			if _, err := os.Stat(e.s.resetDir()); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("reset folder kept", err)
			}
		})
	}
}

// What a resumed reset compares is the chat as the user saw it, as earlier versions kept it.
func TestResetTranscriptIsDisplayText(t *testing.T) {
	rows := transcript([]thread.Item{
		{ID: "one", Kind: thread.KindUserMessage, Text: "internal request header", ComposerText: "Use this one", CreatedAt: now},
		{ID: "two", Kind: thread.KindUserMessage, Attachments: []string{"/staged/private/image.png"}, CreatedAt: now},
	})
	if len(rows) != 2 || rows[0].Text != "Use this one" || rows[1].Text != "[Attachment: image.png]" {
		t.Fatal(rows)
	}
}

func TestResetRefusesAFileInPlaceOfItsFolder(t *testing.T) {
	e := newEnv(t)
	e.set(on)
	if _, err := e.s.Remember("keep this"); err != nil {
		t.Fatal(err)
	}
	e.threads.PutItems(e.resident().ID, thread.Item{ID: "keep", Kind: thread.KindUserMessage, Text: "keep", CreatedAt: now})
	if err := os.WriteFile(e.s.resetDir(), []byte("unrelated"), 0600); err != nil {
		t.Fatal(err)
	}
	r := e.reviewReset()
	if _, err := e.s.Reset(t.Context(), r.Token, "RESET"); err == nil {
		t.Fatal("reset without its intent")
	}
	if next := e.reviewReset(); next.Messages != 1 || next.Memories != 1 || e.s.gate() != nil {
		t.Fatalf("failed reset left Ember unusable: %+v", next)
	}
}
