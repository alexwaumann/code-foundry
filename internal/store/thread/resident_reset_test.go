package thread

import (
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

func TestResetResidentWarm(t *testing.T) {
	t.Parallel()
	// The fake lists no MCP servers, so the turn's check is followed by polls. Each moves the
	// log's sequence, and a reset is refused when one lands after its snapshot.
	e := newEnv(t, func(o *Options) { o.McpPollInterval = time.Hour })
	ctx := e.ctx()
	r, _, err := e.m.EnsureResident(ctx, "ember", ResidentOptions{
		Cwd: e.wt, DisplayName: "Ember", Model: "haiku", Effort: "low", PermissionMode: PermissionSupervised,
		SystemPromptAppend: "previous rules", Prefix: "previous seed",
	})
	if err != nil {
		t.Fatal(err)
	}
	old, err := e.m.Send(ctx, r.ID, Message{Text: "previous message"})
	if err != nil {
		t.Fatal(err)
	}
	e.waitFor(r.ID, "a warm resident", func(s Thread) bool { return s.State == StateConnected && turnOver(s) && s.ContextTokens > 0 })
	e.waitMcp(r.ID, "turn check", func(s *McpStatus) bool { return s != nil })
	e.resumable(r.ID)
	live, _, _, before, err := e.m.lifecycle(r.ID)
	if err != nil || live == nil || before.ClaudeSessionID == "" || e.docID(old.ID) == 0 {
		t.Fatalf("missing process, transcript or search item: %+v, %v", before, err)
	}

	// The gate a disabled resident already has must not need opening for reset.
	e.m.SetResidentGate("ember", func() error { return ErrFailedPrecondition })
	snap := e.items(r.ID)
	evs := bus.Subscribe[ThreadEvent](e.bus, 8)
	defer evs.Close()
	seed := ReseedOptions{SystemPromptAppend: "fresh rules", AddDirs: []string{e.home}, Prefix: "fresh seed"}
	calls := 0
	err = e.m.ResetResident(ctx, r.ID, snap, seed, func() error {
		calls++
		select {
		case <-live.done:
		default:
			t.Error("prepared while the runner was live")
		}
		return nil
	})
	if err != nil || calls != 1 {
		t.Fatalf("reset: %v, prepared %d times", err, calls)
	}
	select {
	case ev := <-evs.C():
		if ev != (ItemsReset{ThreadID: r.ID, Seq: snap.Seq + 1}) {
			t.Fatalf("event = %+v", ev)
		}
	default:
		t.Fatal("no live reset")
	}
	check := func() {
		t.Helper()
		got, ok := e.m.Snapshot().Thread(r.ID)
		if !ok || got.Epoch != before.Epoch+1 || !got.FreshStart || got.SeedPrefix != seed.Prefix ||
			got.SystemPromptAppend != seed.SystemPromptAppend || !slices.Equal(got.SpawnAddDirs, seed.AddDirs) ||
			got.Model != before.Model || got.Effort != before.Effort || got.PermissionMode != before.PermissionMode ||
			got.WorktreePath != before.WorktreePath || got.Name != before.Name || got.ResidentName != before.ResidentName ||
			got.State != StateDisconnected || got.Status != StatusIdle || got.ClaudeSessionID != "" || got.ContextTokens != 0 ||
			got.ContextModel != "" || !got.CacheExpiresAt.IsZero() || !got.LastResultAt.IsZero() || got.HandledThrough != 0 ||
			!got.TurnStartedAt.IsZero() || len(got.Transcripts) != 0 {
			t.Fatalf("after reset: %+v", got)
		}
		if log := e.items(r.ID); len(log.Items) != 0 || len(log.Pending) != 0 || log.Mcp != nil || log.Commands != nil || e.docID(old.ID) != 0 {
			t.Fatalf("log or search still has old state: %+v", log)
		}
	}
	check()
	if _, err := e.m.Send(ctx, r.ID, Message{Text: "disabled"}); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("reset opened the gate: %v", err)
	}
	e.restart()
	check()
	if _, err := e.m.Send(ctx, r.ID, Message{Text: "hello"}); err != nil {
		t.Fatal(err)
	}
	e.waitSent("fresh first prompt", func(m map[string]any) bool { return userTextOf(m) == "fresh seed\n\nhello" })
	argv := e.argvOf()
	cid := argOf(argv, "--session-id")
	if cid == "" || cid == before.ClaudeSessionID || slices.Contains(argv, "--resume") ||
		!strings.HasSuffix(argOf(argv, "--append-system-prompt"), "\n\nfresh rules") {
		t.Fatalf("new process: %q", argv)
	}
	if first := lastUser(e.items(r.ID).Items); first.Ordinal != 1 || first.SeedPrefix != seed.Prefix {
		t.Fatalf("new message: %+v", first)
	}
}

func TestResetResidentScope(t *testing.T) {
	t.Parallel()
	clock := newManualClock()
	e := newEnv(t, withManualClock(clock), func(o *Options) { o.WakeBatch = time.Minute })
	ctx := e.ctx()
	id := e.wakeResident()
	worker := e.connected(CreateOptions{Name: "worker", CreatedBy: id})
	other := e.stopped("other")
	e.putItems(worker.ID, Item{ID: "worker-item", Kind: KindNote, Text: "keep"})
	workerHistory := history(e.items(worker.ID).Items)
	e.putItems(id, Item{ID: "old-item", Kind: KindAssistantText, Text: "forget"})
	e.m.update(id, true, func(rec *record) {
		rec.s.ResumeNote, rec.s.MemoryHash = ResumeNote{Cause: ResumeRestart, At: time.Now()}, "old"
		rec.s.Report = Report{Status: ReportDone, Summary: "old report"}
	})
	buckets := []UsageBucket{{Day: UnknownDay, Model: "old", Requests: 3}}
	e.m.setUsage(id, usageUpdate{total: buckets, sources: map[string][]UsageBucket{"a:agent": buckets},
		runs: []AgentRun{{ID: "agent", Status: AgentDone, Summary: "old report"}}})
	for _, opts := range []SubscribeOptions{
		{SubscriberID: id, TargetEvery: time.Hour},
		{SubscriberID: id, TargetThreadID: worker.ID, Condition: CondError, Repeat: true},
		{SubscriberID: other.ID, TargetThreadID: id, Condition: CondError, Repeat: true},
		{SubscriberID: worker.ID, TargetEvery: time.Hour},
		// This one-shot fires and waits in the batch window.
		{SubscriberID: id, TargetThreadID: worker.ID, Condition: CondIdle},
	} {
		if _, err := e.m.Subscribe(ctx, opts); err != nil {
			t.Fatal(err)
		}
	}
	evs := bus.Subscribe[SubscriptionsChanged](e.bus, 8)
	defer evs.Close()
	if err := e.m.ResetResident(ctx, id, e.items(id), ReseedOptions{}, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-evs.C():
		if got.SubscriberID != id {
			t.Fatalf("subscription event = %+v", got)
		}
	default:
		t.Fatal("missing subscription event")
	}
	clock.Advance(time.Minute)
	e.waitDrained(id)
	check := func() {
		t.Helper()
		snap := e.m.Snapshot()
		r, ok := snap.Thread(id)
		if !ok || r.MemoryHash != "" || r.ResumeNote.Cause != "" || r.Report.Summary != "" ||
			len(r.AgentRuns) != 0 || len(r.Usage) != 0 || !slices.Equal(snap.RetiredUsage, buckets) || len(e.items(id).Items) != 0 {
			t.Fatalf("reset resident = %+v, retired = %+v", r, snap.RetiredUsage)
		}
		if w, ok := snap.Thread(worker.ID); !ok || w.CreatedBy != id || !slices.Equal(workerHistory, history(e.items(worker.ID).Items)) {
			t.Fatalf("worker changed: %+v", w)
		}
		subs, err := e.m.Subscriptions(ctx, "")
		if err != nil || len(subs) != 2 || !slices.ContainsFunc(subs, func(s Subscription) bool { return s.SubscriberID == worker.ID && s.TargetKind == TargetTimer }) ||
			!slices.ContainsFunc(subs, func(s Subscription) bool { return s.SubscriberID == other.ID && s.TargetID == id }) {
			t.Fatalf("remaining subscriptions = %+v, %v", subs, err)
		}
	}
	check()
	e.restart()
	check()
}

func TestResetResidentNoPartialClear(t *testing.T) {
	t.Parallel()
	for _, fail := range []string{"archive", "transaction"} {
		t.Run(fail, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			ctx := e.ctx()
			id := e.wakeResident()
			e.putItems(id, Item{ID: "old", Kind: KindUserMessage, Text: "previous chat"}, Item{ID: "end", Kind: KindTurnEnd, Turn: &TurnEnd{}})
			sub, err := e.m.Subscribe(ctx, SubscribeOptions{SubscriberID: id, TargetEvery: time.Hour})
			if err != nil {
				t.Fatal(err)
			}
			if fail == "transaction" {
				_, err := e.m.opts.DB.ExecContext(ctx, `CREATE TRIGGER refuse_reset BEFORE DELETE ON thread_subscriptions BEGIN SELECT RAISE(ABORT, 'test rollback'); END`)
				if err != nil {
					t.Fatal(err)
				}
			}
			calls := 0
			archiveErr := errors.New("archive failed")
			before := e.items(id)
			err = e.m.ResetResident(ctx, id, before, ReseedOptions{Prefix: "fresh"}, func() error {
				calls++
				if fail == "archive" {
					return archiveErr
				}
				return nil
			})
			if calls != 1 || err == nil || fail == "archive" && !errors.Is(err, archiveErr) || fail == "transaction" && !strings.Contains(err.Error(), "test rollback") {
				t.Fatalf("prepare called %d times, err = %v", calls, err)
			}
			check := func() {
				t.Helper()
				s, _ := e.m.Snapshot().Thread(id)
				if _, ok := e.subscription(sub.Subscription.ID); !ok || s.Epoch != 1 || s.SeedPrefix != "" || e.docID("old") == 0 ||
					!slices.Equal(history(e.items(id).Items), history(before.Items)) {
					t.Fatalf("partial reset after %s failure: %+v", fail, s)
				}
			}
			check()
			e.restart()
			check()
			if fail == "transaction" {
				if _, err := e.m.opts.DB.ExecContext(ctx, "DROP TRIGGER refuse_reset"); err != nil {
					t.Fatal(err)
				}
				if err := e.m.ResetResident(ctx, id, e.items(id), ReseedOptions{Prefix: "fresh"}, func() error { return nil }); err != nil {
					t.Fatalf("resume reset: %v", err)
				}
			}
		})
	}
}

func TestResetResidentRefusals(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	ctx := e.ctx()
	id := e.wakeResident()
	ordinary := e.stopped("other")
	prepare := func() error { t.Error("prepared a refused reset"); return nil }
	reset := func(s ItemsSnapshot) error { return e.m.ResetResident(ctx, s.ThreadID, s, ReseedOptions{}, prepare) }
	if err := reset(e.items(ordinary.ID)); !errors.Is(err, ErrFailedPrecondition) {
		t.Errorf("normal thread: %v", err)
	}
	if err := e.m.ResetResident(ctx, id, e.items(id), ReseedOptions{AddDirs: []string{"relative"}}, prepare); !errors.Is(err, ErrInvalidArgument) {
		t.Errorf("invalid seed: %v", err)
	}
	before := e.items(id)
	e.putItems(id, Item{ID: "u", Kind: KindUserMessage, Text: "new"})
	if err := reset(before); !errors.Is(err, ErrFailedPrecondition) {
		t.Errorf("message arrived: %v", err)
	}
	before = e.items(id)
	for _, tc := range []struct {
		name string
		edit func(*ItemsSnapshot)
	}{
		{"wrong log", func(s *ItemsSnapshot) { s.ThreadID = ordinary.ID }},
		{"wrong sequence", func(s *ItemsSnapshot) { s.Seq++ }},
		{"missing message", func(s *ItemsSnapshot) { s.Items = nil }},
		{"same sequence, different text", func(s *ItemsSnapshot) { s.Items[0].Text = "other" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			snap := e.items(id)
			tc.edit(&snap)
			if err := e.m.ResetResident(ctx, id, snap, ReseedOptions{}, prepare); !errors.Is(err, ErrFailedPrecondition) {
				t.Fatalf("reset = %v", err)
			}
		})
	}
	if !reflect.DeepEqual(before, e.items(id)) {
		t.Fatal("a refused reset changed the log")
	}
}

func TestResetResidentWork(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		edit func(*Thread)
		item Item
	}{
		{name: "starting", edit: func(s *Thread) { s.State = StateStarting }},
		{name: "busy", edit: func(s *Thread) { s.Status = StatusBusy }},
		{name: "first prompt", edit: func(s *Thread) { s.PendingFirst = &PendingFirst{} }},
		{name: "background", edit: func(s *Thread) { s.BackgroundShellsRunning = 1 }},
		{name: "wake due", edit: func(s *Thread) { s.WakePending = true }},
		{name: "queued", item: Item{ID: "u", Kind: KindUserMessage, Queued: true}},
		{name: "streaming", item: Item{ID: "a", Kind: KindAssistantText, Streaming: true}},
		{name: "pending", item: Item{ID: "q", Kind: KindQuestion, Request: &Request{State: RequestPending}}},
		{name: "running tool", item: Item{ID: "t", Kind: KindToolCall, Tool: &ToolCall{Status: ToolRunning}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			id := e.wakeResident()
			if tc.edit != nil {
				e.m.update(id, false, func(r *record) { tc.edit(&r.s) })
			} else {
				e.putItems(id, tc.item)
			}
			before := e.items(id)
			err := e.m.ResetResident(e.ctx(), id, before, ReseedOptions{}, func() error { t.Error("prepared while working"); return nil })
			if !errors.Is(err, ErrFailedPrecondition) || !reflect.DeepEqual(before, e.items(id)) {
				t.Fatalf("reset = %v, log = %+v", err, e.items(id))
			}
		})
	}
}

// The caller has passed the point where replacing the gate could stop it.
// Neither a Send nor a start without a prompt may cross the reset.
func TestResetResidentInFlight(t *testing.T) {
	t.Parallel()
	for _, action := range []string{"send", "refresh"} {
		t.Run(action, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			id := e.wakeResident()
			ctx := e.ctx()
			entered, release := make(chan struct{}), make(chan struct{})
			e.m.SetResidentGate("ember", func() error {
				close(entered)
				<-release
				return ErrFailedPrecondition
			})
			done := make(chan error, 1)
			go func() {
				var err error
				if action == "send" {
					_, err = e.m.Send(ctx, id, Message{Text: "in flight"})
				} else {
					_, err = e.m.McpStatus(ctx, id, true)
				}
				done <- err
			}()
			select {
			case <-entered:
			case err := <-done:
				t.Fatalf("gate was skipped: %v", err)
			}
			err := e.m.ResetResident(ctx, id, e.items(id), ReseedOptions{}, func() error { t.Error("prepared during start"); return nil })
			close(release)
			if !errors.Is(<-done, ErrFailedPrecondition) || !errors.Is(err, ErrFailedPrecondition) {
				t.Fatalf("reset during %s = %v", action, err)
			}
		})
	}
}

// The status can lag the stream. The process itself has the final say.
func TestResetResidentLiveTurn(t *testing.T) {
	t.Parallel()
	e := newFixtureEnvAt(t, hangFixture(t), nil)
	id := e.wakeResident()
	ctx := e.ctx()
	if _, err := e.m.Send(ctx, id, Message{Text: "keep working"}); err != nil {
		t.Fatal(err)
	}
	e.waitFor(id, "busy", func(s Thread) bool { return s.State == StateConnected && s.Status == StatusBusy })
	e.setStep(id, atPrompt)
	err := e.m.ResetResident(ctx, id, e.items(id), ReseedOptions{}, func() error { t.Error("prepared during a turn"); return nil })
	if s, _ := e.m.Snapshot().Thread(id); !errors.Is(err, ErrFailedPrecondition) || s.State != StateConnected {
		t.Fatalf("reset during turn = %v, state = %v", err, s.State)
	}
}
