package undo_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// clock is a test's time, moved by hand.
type clock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

// rules says where each part stands by its id, and records what was finished.
type rules struct {
	mu       sync.Mutex
	where    map[string]undo.Where
	finished []string
}

func (r *rules) Stands(_ context.Context, _ undo.Undo, p undo.Part) (undo.Where, string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.where[p.ID], "changed by a test"
}

func (r *rules) Finish(_ context.Context, u undo.Undo, p undo.Part) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.finished = append(r.finished, u.Label+"/"+p.ID)
}

func (r *rules) set(id string, w undo.Where) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.where[id] = w
}

type fixture struct {
	m     *undo.Manager
	db    *sql.DB
	clock *clock
	rules *rules
	bus   *bus.Bus
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	d := dbtest.Open(t)
	c := &clock{now: time.Date(2027, 1, 2, 14, 0, 0, 0, time.UTC)}
	b := bus.New()
	m := undo.New(undo.Options{DB: d, Bus: b, Now: c.Now})
	r := &rules{where: map[string]undo.Where{}}
	m.SetRules(r)
	return fixture{m: m, db: d, clock: c, rules: r, bus: b}
}

// record makes an undo as a store's act does: in the act's transaction, then Made.
func (f fixture) record(t *testing.T, p undo.Plan, parts ...undo.Part) *undo.Undo {
	t.Helper()
	u, warning, err := f.recordErr(p, nil, parts...)
	if err != nil || warning != "" {
		t.Fatalf("record: %v %q", err, warning)
	}
	return u
}

func (f fixture) recordErr(p undo.Plan, before func(*undo.Recorder), parts ...undo.Part) (*undo.Undo, string, error) {
	ctx := context.Background()
	r := f.m.Recorder(p)
	if before != nil {
		before(r)
	}
	ctx = undo.WithRecorder(ctx, r)
	tx, err := f.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, "", err
	}
	if err := undo.Record(ctx, tx, parts...); err != nil {
		_ = tx.Rollback()
		return nil, "", err
	}
	if err := tx.Commit(); err != nil {
		return nil, "", err
	}
	u, warning := r.Made(ctx)
	return u, warning, nil
}

func plan(principal, label string) undo.Plan {
	return undo.Plan{Command: "workspace.edit", Principal: principal, Class: undo.Exact, Label: label}
}

func part(id string) undo.Part { return undo.Part{ID: id, Data: json.RawMessage(`{"x":1}`)} }

func TestRecordGoesInWithTheAct(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	u := f.record(t, plan(undo.User, "Removed beta"), part("beta"))
	if u == nil || !strings.HasPrefix(u.ID, "u-") || len(u.ID) != 14 || u.State != undo.Live || u.Action != "Undo" {
		t.Fatalf("made %+v", u)
	}
	if want := f.clock.Now().Add(undo.For); !u.ExpiresAt.Equal(want) {
		t.Errorf("expires %v, want %v", u.ExpiresAt, want)
	}

	// An act whose transaction does not commit leaves no undo.
	r := f.m.Recorder(plan(undo.User, "Rolled back"))
	rctx := undo.WithRecorder(ctx, r)
	tx, err := f.db.BeginTx(rctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := undo.Record(rctx, tx, part("gamma")); err != nil {
		t.Fatal(err)
	}
	_ = tx.Rollback()
	if got, _ := r.Made(rctx); got != nil {
		t.Errorf("a rolled back act made %+v", got)
	}

	// A call that records none writes nothing, and nor does one with no parts.
	tx, _ = f.db.BeginTx(ctx, nil)
	if err := undo.Record(ctx, tx, part("x")); err != nil {
		t.Fatal(err)
	}
	if err := undo.Record(undo.WithRecorder(ctx, f.m.Recorder(plan(undo.User, "none"))), tx); err != nil {
		t.Fatal(err)
	}
	_ = tx.Commit()
	list, _ := f.m.List(ctx, undo.User)
	if len(list) != 1 || list[0].ID != u.ID {
		t.Errorf("list %+v, want only %s", list, u.ID)
	}
}

// write is one write of a call whose act is several: its parts go in its own transaction,
// which commits unless rollback.
func (f fixture) write(t *testing.T, ctx context.Context, rollback bool, parts ...undo.Part) {
	t.Helper()
	tx, err := f.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := undo.Record(ctx, tx, parts...); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if rollback {
		_ = tx.Rollback()
		return
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func partIDs(u *undo.Undo) string {
	if u == nil {
		return "none"
	}
	var ids []string
	for _, p := range u.Parts {
		ids = append(ids, p.ID)
	}
	return strings.Join(ids, " ")
}

// step is one write of a call: its parts, and whether its transaction rolls back.
type step struct {
	parts    []undo.Part
	rollback bool
}

// A call that writes several times has one undo, of the writes that committed: each adds its
// parts in its own transaction.
func TestSeveralWritesOneUndo(t *testing.T) {
	big := undo.Part{ID: "big", Data: json.RawMessage(`"` + strings.Repeat("x", undo.MaxParts-100) + `"`)}
	tests := []struct {
		name string
		// writes are the parts of each write, and whether it rolls back.
		writes        []step
		want, warning string
	}{
		{name: "each write adds its parts", writes: []step{{parts: []undo.Part{part("a")}}, {parts: []undo.Part{part("b"), part("c")}}}, want: "a b c"},
		{name: "a write that did not commit adds nothing", writes: []step{{parts: []undo.Part{part("a")}}, {parts: []undo.Part{part("b")}, rollback: true}, {parts: []undo.Part{part("c")}}}, want: "a c"},
		{name: "a first write that did not commit leaves the next to start it", writes: []step{{parts: []undo.Part{part("a")}, rollback: true}, {parts: []undo.Part{part("b")}}}, want: "b"},
		{name: "over the bound there is none, rather than one of only some", writes: []step{{parts: []undo.Part{part("a")}}, {parts: []undo.Part{big, part("b")}}, {parts: []undo.Part{part("c")}}}, want: "none", warning: "this cannot be undone: too large to record"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			r := f.m.Recorder(plan(undo.User, "several"))
			ctx := undo.WithRecorder(context.Background(), r)
			for _, w := range tt.writes {
				f.write(t, ctx, w.rollback, w.parts...)
			}
			u, warning := r.Made(ctx)
			if got := partIDs(u); got != tt.want || warning != tt.warning {
				t.Errorf("parts %s, warning %q; want %s, %q", got, warning, tt.want, tt.warning)
			}
			if list, _ := f.m.List(ctx, undo.User); len(list) > 1 || (len(list) == 1) != (u != nil) {
				t.Errorf("listed %+v", list)
			}
		})
	}
}

// A command that put back all it did forgets its undo; one that writes after that starts anew.
func TestForget(t *testing.T) {
	f := newFixture(t)
	r := f.m.Recorder(plan(undo.User, "rolled back"))
	ctx := undo.WithRecorder(context.Background(), r)
	f.write(t, ctx, false, part("a"))
	heard := bus.Subscribe[undo.Changed](f.bus, 4)
	defer heard.Close()
	r.Forget(ctx)
	if list, _ := f.m.List(ctx, undo.User); len(list) != 0 {
		t.Errorf("listed %+v after Forget", list)
	}
	select {
	case <-heard.C():
	case <-time.After(time.Second):
		t.Error("Forget was not announced: a watch of undo.list that read the record keeps it")
	}
	if u, _ := r.Made(ctx); u != nil {
		t.Errorf("made %+v after Forget", u)
	}
	f.write(t, ctx, false, part("b"))
	if u, _ := r.Made(ctx); partIDs(u) != "b" {
		t.Errorf("a write after Forget: %s, want b", partIDs(u))
	}
	(*undo.Recorder)(nil).Forget(ctx) // a call that records none
}

func TestTooLargeToRecord(t *testing.T) {
	f := newFixture(t)
	big := undo.Part{ID: "big", Data: json.RawMessage(`"` + strings.Repeat("x", undo.MaxParts) + `"`)}
	u, warning, err := f.recordErr(plan(undo.User, "big"), nil, big)
	if err != nil || u != nil || warning != "this cannot be undone: too large to record" {
		t.Errorf("too large: %+v %q %v", u, warning, err)
	}
	// A call whose question went for its undo may not go on without it.
	_, _, err = f.recordErr(plan(undo.User, "big"), (*undo.Recorder).Vouch, big)
	if !errors.Is(err, undo.ErrTooLarge) {
		t.Errorf("vouched: %v, want ErrTooLarge", err)
	}
}

// What a part too large to keep holds back is finished once the act ends, as it would have
// been at once without an undo, where it stands as the act left it.
func TestTooLargeToRecordFinishes(t *testing.T) {
	f := newFixture(t)
	big := undo.Part{ID: "big", Data: json.RawMessage(`"` + strings.Repeat("x", undo.MaxParts) + `"`)}
	f.rules.set("big", undo.AsLeft)
	if _, _, err := f.recordErr(plan(undo.User, "held"), nil, big); err != nil {
		t.Fatal(err)
	}
	f.rules.set("big", undo.AsBefore)
	if _, _, err := f.recordErr(plan(undo.User, "not done"), nil, big); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(f.rules.finished, ","); got != "held/big" {
		t.Errorf("finished %q, want held/big alone", got)
	}
}

func TestUsedOnce(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	u := f.record(t, plan(undo.User, "once"), part("a"))
	const presses = 8
	var wg sync.WaitGroup
	errs := make(chan error, presses)
	for range presses {
		wg.Go(func() {
			_, err := f.m.Take(ctx, u.ID, undo.User)
			errs <- err
		})
	}
	wg.Wait()
	close(errs)
	took := 0
	for err := range errs {
		switch {
		case err == nil:
			took++
		case !errors.Is(err, undo.ErrUsed):
			t.Errorf("press: %v, want ErrUsed", err)
		}
	}
	if took != 1 {
		t.Fatalf("%d presses took it, want 1", took)
	}
	if err := f.m.End(ctx, u.ID, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := f.m.Take(ctx, u.ID, undo.User); !errors.Is(err, undo.ErrUsed) {
		t.Errorf("after use: %v, want ErrUsed", err)
	}
	if list, _ := f.m.List(ctx, undo.User); len(list) != 0 {
		t.Errorf("a used undo is listed: %+v", list)
	}
}

// What is still to put back keeps the undo live, with those parts alone.
func TestWhatIsLeftGoesBackToLive(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	u := f.record(t, plan(undo.User, "declined"), part("a"), part("b"))
	if _, err := f.m.Take(ctx, u.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	if _, err := f.m.Take(ctx, u.ID, undo.User); !errors.Is(err, undo.ErrUsed) {
		t.Errorf("while running: %v, want ErrUsed", err)
	}
	if err := f.m.End(ctx, u.ID, u.Parts[1:]); err != nil {
		t.Fatal(err)
	}
	if got, err := f.m.Get(ctx, u.ID, undo.User); err != nil || len(got.Parts) != 1 || got.Parts[0].ID != u.Parts[1].ID {
		t.Errorf("back to live: %+v %v, want the part left alone", got.Parts, err)
	}
	// Its time ran out while it ran: used all the same.
	if _, err := f.m.Take(ctx, u.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	f.clock.add(undo.For)
	if err := f.m.End(ctx, u.ID, u.Parts[1:]); err != nil {
		t.Fatal(err)
	}
	if _, err := f.m.Get(ctx, u.ID, undo.User); !errors.Is(err, undo.ErrUsed) {
		t.Errorf("ran out while it ran: %v, want ErrUsed", err)
	}
}

func TestWhoMayUse(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	mine := f.record(t, plan(undo.User, "the user's"), part("a"))
	thread := undo.ThreadPrincipal("s-1")
	its := f.record(t, plan(thread, "the thread's"), part("b"))
	other := undo.ThreadPrincipal("s-2")

	for _, c := range []struct {
		by, id string
		want   error
	}{
		{undo.User, mine.ID, nil},
		{undo.User, its.ID, nil}, // the user may use every undo
		{thread, its.ID, nil},
		{thread, mine.ID, undo.ErrNotFound}, // as if there were none
		{other, its.ID, undo.ErrNotFound},
		{"", mine.ID, undo.ErrNotFound},
		{undo.User, "u-000000000000", undo.ErrNotFound},
	} {
		if _, err := f.m.Get(ctx, c.id, c.by); !errors.Is(err, c.want) && (err != nil || c.want != nil) {
			t.Errorf("%s uses %s: %v, want %v", c.by, c.id, err, c.want)
		}
	}
	ids := func(by string) string {
		list, err := f.m.List(ctx, by)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, u := range list {
			out = append(out, u.Label)
		}
		return strings.Join(out, ", ")
	}
	if got := ids(undo.User); got != "the thread's, the user's" {
		t.Errorf("the user's list: %s", got)
	}
	if got := ids(thread); got != "the thread's" {
		t.Errorf("the thread's list: %s", got)
	}
	if got := ids(other); got != "" {
		t.Errorf("another thread's list: %s", got)
	}
}

func TestExpiryFollowsTheMovedOnRule(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	u := f.record(t, plan(undo.User, "held"), part("still"), part("moved"), part("gone"), part("back"))
	f.rules.set("moved", undo.Moved)
	f.rules.set("gone", undo.Gone)
	f.rules.set("back", undo.AsBefore)
	changes := bus.Subscribe[undo.Changed](f.bus, 4)
	defer changes.Close()

	f.clock.add(undo.For - time.Second)
	f.m.Sweep(ctx)
	if len(f.rules.finished) != 0 {
		t.Fatalf("finished before its time: %v", f.rules.finished)
	}
	f.clock.add(time.Second)
	if _, err := f.m.Get(ctx, u.ID, undo.User); !errors.Is(err, undo.ErrExpired) {
		t.Errorf("at its time: %v, want ErrExpired", err)
	}
	if list, _ := f.m.List(ctx, undo.User); len(list) != 0 {
		t.Errorf("listed at its time: %+v", list)
	}
	f.m.Sweep(ctx)
	if got := strings.Join(f.rules.finished, " "); got != "held/still" {
		t.Errorf("finished %q, want only what still stands as the change left it", got)
	}
	select {
	case e := <-changes.C():
		if e.ID != u.ID {
			t.Errorf("announced %+v", e)
		}
	default:
		t.Error("the expiry was not announced")
	}
	// It is kept for a day, so that a late press says that it ran out, then forgotten.
	f.clock.add(23 * time.Hour)
	f.m.Sweep(ctx)
	var out *undo.ExpiredError
	if _, err := f.m.Take(ctx, u.ID, undo.User); !errors.As(err, &out) || !out.At.Equal(u.ExpiresAt) {
		t.Errorf("a late press: %v, want ErrExpired at its time %v", err, u.ExpiresAt)
	}
	f.clock.add(time.Hour)
	f.m.Sweep(ctx)
	if _, err := f.m.Take(ctx, u.ID, undo.User); !errors.Is(err, undo.ErrNotFound) {
		t.Errorf("after a day: %v, want ErrNotFound", err)
	}
	if len(f.rules.finished) != 1 {
		t.Errorf("finished again: %v", f.rules.finished)
	}
}

func TestNoExpiry(t *testing.T) {
	f := newFixture(t)
	p := plan(undo.User, "theme")
	p.For = -1
	u := f.record(t, p, part("a"))
	if !u.ExpiresAt.IsZero() {
		t.Fatalf("expires %v", u.ExpiresAt)
	}
	f.clock.add(48 * time.Hour)
	f.m.Sweep(context.Background())
	if _, err := f.m.Get(context.Background(), u.ID, undo.User); err != nil {
		t.Errorf("after two days: %v", err)
	}
}

func TestTheOldestPastTheBoundEnds(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	thread := undo.ThreadPrincipal("s-1")
	var first *undo.Undo
	for i := range undo.MaxLive {
		u := f.record(t, plan(undo.User, fmt.Sprint("u", i)), part("p"))
		if i == 0 {
			first = u
		}
		f.record(t, plan(thread, fmt.Sprint("t", i)), part("p"))
		f.clock.add(time.Millisecond)
	}
	if len(f.rules.finished) != 0 {
		t.Fatalf("finished at the bound: %v", f.rules.finished)
	}
	pushed := f.clock.Now()
	f.record(t, plan(undo.User, "newest"), part("p"))
	if got := strings.Join(f.rules.finished, " "); got != "u0/p" {
		t.Errorf("finished %q, want the user's oldest alone", got)
	}
	// It ran out when the newest pushed it out, well before its time.
	var out *undo.ExpiredError
	if _, err := f.m.Get(ctx, first.ID, undo.User); !errors.As(err, &out) || !out.At.Equal(pushed) {
		t.Errorf("the oldest: %v, want ErrExpired at %v", err, pushed)
	}
	if list, _ := f.m.List(ctx, thread); len(list) != undo.MaxLive {
		t.Errorf("the thread has %d live, want %d: another principal's undos are not pushed out", len(list), undo.MaxLive)
	}
}

func TestSettleAfterACrash(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	// The daemon died while undo.run ran: one part was put back, one was not reached, one changed.
	running := f.record(t, plan(undo.User, "running"), part("back"), part("left"), part("moved"))
	if _, err := f.m.Take(ctx, running.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	// All of another one was put back.
	done := f.record(t, plan(undo.User, "done"), part("back"))
	if _, err := f.m.Take(ctx, done.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	// And a pending one: written before an act on disk, which happened for one part only.
	if _, err := f.db.ExecContext(ctx, `INSERT INTO undos (id, command, principal, class, action, label, parts, state, created_at, expires_at)
		VALUES ('u-aaaaaaaaaaaa', 'project.delete', 'user', 'exact', 'Undo', 'pending', '[{"id":"left"},{"id":"back"}]', 'pending', ?, ?)`,
		f.clock.Now().UnixMilli(), f.clock.Now().Add(undo.For).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.ExecContext(ctx, `INSERT INTO undos (id, command, principal, class, action, label, parts, state, created_at, expires_at)
		VALUES ('u-bbbbbbbbbbbb', 'project.delete', 'user', 'exact', 'Undo', 'never', '[{"id":"back"}]', 'pending', ?, ?)`,
		f.clock.Now().UnixMilli(), f.clock.Now().Add(undo.For).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	f.rules.set("back", undo.AsBefore)
	f.rules.set("moved", undo.Moved)

	f.m.Settle(ctx)

	u, err := f.m.Get(ctx, running.ID, undo.User)
	if err != nil || len(u.Parts) != 1 || u.Parts[0].ID != "left" {
		t.Errorf("running: %+v %v, want live with the part that was not reached", u, err)
	}
	if !u.ExpiresAt.Equal(running.ExpiresAt) {
		t.Errorf("a crash gave it more time: %v, was %v", u.ExpiresAt, running.ExpiresAt)
	}
	if _, err := f.m.Get(ctx, done.ID, undo.User); !errors.Is(err, undo.ErrUsed) {
		t.Errorf("all put back: %v, want ErrUsed", err)
	}
	p, err := f.m.Get(ctx, "u-aaaaaaaaaaaa", undo.User)
	if err != nil || len(p.Parts) != 1 || p.Parts[0].ID != "left" {
		t.Errorf("pending: %+v %v, want live with the part whose act happened", p, err)
	}
	if _, err := f.m.Get(ctx, "u-bbbbbbbbbbbb", undo.User); !errors.Is(err, undo.ErrNotFound) {
		t.Errorf("pending whose act did not happen: %v, want it gone", err)
	}
}

func TestSettleDoesNotGiveMoreTime(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	u := f.record(t, plan(undo.User, "late"), part("left"))
	if _, err := f.m.Take(ctx, u.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	f.clock.add(undo.For)
	f.m.Settle(ctx)
	if _, err := f.m.Get(ctx, u.ID, undo.User); !errors.Is(err, undo.ErrExpired) {
		t.Errorf("ran out during the crash: %v, want ErrExpired", err)
	}
	if got := strings.Join(f.rules.finished, " "); got != "late/left" {
		t.Errorf("finished %q: what it held ends as at any expiry", got)
	}
}

// Only a thread's and a plugin's changes may show in a thread.
func TestShownInThread(t *testing.T) {
	for principal, want := range map[string]bool{
		undo.User:                       false,
		"search:q-1":                    false,
		undo.ThreadPrincipal("s-1"):     true,
		undo.PluginPrincipal("tidy-up"): true,
		"thread:":                       false,
	} {
		if got := undo.ShownInThread(principal); got != want {
			t.Errorf("ShownInThread(%q) = %v, want %v", principal, got, want)
		}
	}
}
