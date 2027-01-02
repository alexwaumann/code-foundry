package undo_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

func lastingPlan(principal, label string) undo.Plan {
	p := plan(principal, label)
	p.For = -1
	return p
}

// Undos without an expiry are bounded apart from the rest: they push out none of the principal's
// short ones, and the oldest of them ends past their own bound.
func TestLastingUndosAreBoundedApart(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	for i := range undo.MaxLive {
		f.record(t, plan(undo.User, fmt.Sprint("short", i)), part("p"))
		f.clock.add(time.Millisecond)
	}
	var first *undo.Undo
	for i := range undo.MaxLive + 1 {
		u := f.record(t, lastingPlan(undo.User, fmt.Sprint("lasting", i)), part("p"))
		if i == 0 {
			first = u
		}
		f.clock.add(time.Millisecond)
	}
	list, err := f.m.List(ctx, undo.User)
	if err != nil {
		t.Fatal(err)
	}
	short, lasting := 0, 0
	for _, u := range list {
		if u.ExpiresAt.IsZero() {
			lasting++
		} else {
			short++
		}
	}
	if short != undo.MaxLive || lasting != undo.MaxLive {
		t.Errorf("live: %d short, %d lasting; want %d of each", short, lasting, undo.MaxLive)
	}
	if _, err := f.m.Get(ctx, first.ID, undo.User); !errors.Is(err, undo.ErrExpired) {
		t.Errorf("the oldest lasting one: %v, want ErrExpired", err)
	}
}

// The sweep ends an undo without an expiry once what it puts back is gone, and only then.
func TestSweepEndsLastingOnceGone(t *testing.T) {
	tests := []struct {
		where undo.Where
		ends  bool
	}{
		{undo.AsLeft, false},
		{undo.AsBefore, false},
		{undo.Moved, false},
		{undo.Gone, true},
	}
	for _, tt := range tests {
		t.Run(fmt.Sprint(tt.where), func(t *testing.T) {
			f := newFixture(t)
			ctx := context.Background()
			u := f.record(t, lastingPlan(undo.User, "theme"), part("a"))
			f.rules.set("a", tt.where)
			f.m.Sweep(ctx)
			_, err := f.m.Get(ctx, u.ID, undo.User)
			if ended := errors.Is(err, undo.ErrExpired); ended != tt.ends {
				t.Errorf("ended = %v (%v), want %v", ended, err, tt.ends)
			}
		})
	}
}

// The list says where an undo without an expiry stands, and nothing of one with an expiry.
func TestListSaysWhereLastingStands(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	short := f.record(t, plan(undo.User, "short"), part("s"))
	lasting := f.record(t, lastingPlan(undo.User, "lasting"), part("l"))
	f.rules.set("s", undo.Moved)
	f.rules.set("l", undo.Moved)
	list, err := f.m.List(ctx, undo.User)
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range list {
		switch u.ID {
		case short.ID:
			if u.Stands != nil {
				t.Errorf("the short one stands %+v, want nothing", *u.Stands)
			}
		case lasting.ID:
			if u.Stands == nil || u.Stands.Where != undo.Moved || u.Stands.Why == "" {
				t.Errorf("the lasting one stands %+v", u.Stands)
			}
		}
	}
}

// Recheck announces an undo without an expiry once when first seen and then only when where it
// stands changed.
func TestRecheckAnnouncesOnlyChanges(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	u := f.record(t, lastingPlan(undo.User, "lasting"), part("l"))
	f.record(t, plan(undo.User, "short"), part("s"))
	sub := bus.Subscribe[undo.Changed](f.bus, 16)
	defer sub.Close()
	heard := func() []string {
		var ids []string
		for {
			select {
			case ev := <-sub.C():
				ids = append(ids, ev.ID)
			default:
				return ids
			}
		}
	}
	f.m.Recheck(ctx)
	if got := heard(); len(got) != 1 || got[0] != u.ID {
		t.Fatalf("first recheck announced %v, want the lasting one", got)
	}
	f.m.Recheck(ctx)
	if got := heard(); len(got) != 0 {
		t.Fatalf("nothing changed, announced %v", got)
	}
	f.rules.set("l", undo.Moved)
	f.rules.set("s", undo.Moved)
	f.m.Recheck(ctx)
	if got := heard(); len(got) != 1 || got[0] != u.ID {
		t.Fatalf("after a move announced %v, want the lasting one alone", got)
	}
}

// An undo that ends used is told Undone only when everything it took is back as before: not when a
// part was refused, and not when it is live again for another press. A run that a crash cut
// says it at the next start, when the start finds it done.
func TestUndoneOnlyWhenAllIsBack(t *testing.T) {
	tests := []struct {
		name  string
		after map[string]undo.Where // where each part stands once the way back ran
		left  []string              // parts kept for another press
		crash bool                  // the daemon stopped before End
		want  bool
	}{
		{name: "all put back", after: map[string]undo.Where{"a": undo.AsBefore, "b": undo.AsBefore}, want: true},
		{name: "one refused for good", after: map[string]undo.Where{"a": undo.AsBefore, "b": undo.Moved}},
		{name: "one kept for another press", after: map[string]undo.Where{"a": undo.AsBefore, "b": undo.AsLeft}, left: []string{"b"}},
		{name: "a crash after all was put back", after: map[string]undo.Where{"a": undo.AsBefore, "b": undo.AsBefore}, crash: true, want: true},
		{name: "a crash after part was put back", after: map[string]undo.Where{"a": undo.AsBefore, "b": undo.AsLeft}, crash: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			ctx := context.Background()
			u := f.record(t, plan(undo.ThreadPrincipal("s-1"), "two"), part("a"), part("b"))
			var told []undo.Undo
			f.m.OnUndone(func(_ context.Context, u undo.Undo) { told = append(told, u) })
			if _, err := f.m.Take(ctx, u.ID, undo.User); err != nil {
				t.Fatal(err)
			}
			for id, w := range tt.after {
				f.rules.set(id, w)
			}
			if tt.crash {
				f.m.Settle(ctx)
			} else {
				var left []undo.Part
				for _, id := range tt.left {
					left = append(left, part(id))
				}
				if err := f.m.End(ctx, u.ID, left); err != nil {
					t.Fatal(err)
				}
			}
			// Told before End or Settle returned.
			switch {
			case !tt.want && len(told) != 0:
				t.Errorf("told %+v", told)
			case tt.want && (len(told) != 1 || told[0].ID != u.ID || told[0].Principal != undo.ThreadPrincipal("s-1")):
				t.Errorf("told %+v, want %s", told, u.ID)
			}
		})
	}
}
