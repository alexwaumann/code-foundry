package composer

import (
	"errors"
	"fmt"
	"slices"
	"testing"
)

// What is staged for a thread waits, in order, until it is taken once.
func TestPutTake(t *testing.T) {
	s := New()
	a := Staged{Text: "one", Attachments: []Attachment{{Path: "/att/1.png", Name: "shot.png"}}}
	b := Staged{Text: "two"}
	for _, st := range []Staged{a, b} {
		if err := s.Put("s-1", st); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Put("s-2", Staged{Text: "other"}); err != nil {
		t.Fatal(err)
	}
	if n := s.Held("s-1"); n != 2 {
		t.Fatalf("held %d, want 2", n)
	}
	if holding := slices.Sorted(slices.Values(s.Holding())); !slices.Equal(holding, []string{"s-1", "s-2"}) {
		t.Fatalf("holding %v, want s-1 and s-2", holding)
	}
	got := s.Take("s-1")
	if len(got) != 2 || got[0].Text != "one" || got[1].Text != "two" || !slices.Equal(got[0].Attachments, a.Attachments) {
		t.Fatalf("took %+v", got)
	}
	if again := s.Take("s-1"); again == nil || len(again) != 0 {
		t.Fatalf("taken twice: %#v, want an empty list", again)
	}
	if got := s.Take("s-2"); len(got) != 1 || got[0].Text != "other" {
		t.Fatalf("another thread's: %+v", got)
	}
	if holding := s.Holding(); len(holding) != 0 {
		t.Fatalf("holding %v once all is taken", holding)
	}
}

// A thread holds MostHeld at the most, and takes more once a window has taken them.
func TestFull(t *testing.T) {
	s := New()
	for i := range MostHeld {
		if err := s.Put("s-1", Staged{Text: fmt.Sprint(i)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Put("s-1", Staged{Text: "past"}); !errors.Is(err, ErrFull) {
		t.Fatalf("past the limit: %v", err)
	}
	if err := s.Put("s-2", Staged{Text: "another thread"}); err != nil {
		t.Fatalf("another thread: %v", err)
	}
	s.Take("s-1")
	if err := s.Put("s-1", Staged{Text: "again"}); err != nil {
		t.Fatalf("after a take: %v", err)
	}
}
