package unsaved

import (
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

func TestEditByEtag(t *testing.T) {
	s := New(nil)
	first, err := s.Edit("/r/a", "/a", "one", "10.abc.1")
	if err != nil {
		t.Fatal(err)
	}
	if first.Base != "10.abc.1" || !IsTextEtag(first.Etag) || IsTextEtag(first.Base) {
		t.Fatalf("first hand-in = %+v, want the file's etag as its base and a text's etag", first)
	}
	second, err := s.Edit("/r/a", "/a", "two", first.Etag)
	if err != nil {
		t.Fatal(err)
	}
	if second.Base != first.Base || second.Etag == first.Etag {
		t.Fatalf("second hand-in = %+v, want the same base and a new etag", second)
	}
	// A tab that is behind: it names the first text, or the file.
	for _, behind := range []string{first.Etag, "10.abc.1", ""} {
		if _, err := s.Edit("/r/a", "/a", "mine", behind); !errors.Is(err, ErrBehind) {
			t.Errorf("hand-in over %q = %v, want ErrBehind", behind, err)
		}
	}
	if got, _ := s.Get("/r/a"); got.Text != "two" {
		t.Fatalf("held %q after the refusals, want two", got.Text)
	}
}

func TestEditAfterTheTextWent(t *testing.T) {
	// The daemon restarted, or another tab saved: a text's etag that is no longer held starts the
	// text again over the file it began on, so a window never shows its text as saved.
	s := New(nil)
	old := New(nil)
	was, _ := old.Edit("/r/a", "/a", "typed", "10.abc.1")
	again, err := s.Edit("/r/a", "/a", "typed", was.Etag)
	if err != nil {
		t.Fatal(err)
	}
	if again.Base != "10.abc.1" || again.Etag == was.Etag {
		t.Fatalf("hand-in again = %+v, want the old base and a new etag", again)
	}
	// A file that was not there begins on nothing.
	made, _ := old.Edit("/r/new", "/new", "x", "")
	got, err := s.Edit("/r/new", "/new", "x", made.Etag)
	if err != nil || got.Base != "" {
		t.Fatalf("hand-in of a new file again = %+v, %v; want base empty", got, err)
	}
}

func TestDiscard(t *testing.T) {
	s := New(nil)
	a, _ := s.Edit("/r/a", "/a", "one", "e1")
	b, _ := s.Edit("/r/a", "/a", "two", a.Etag)
	if ok, err := s.Discard("/r/a", a.Etag); ok || !errors.Is(err, ErrBehind) {
		t.Fatalf("discard of an older text = %v, %v; want ErrBehind, and the newer text kept", ok, err)
	}
	if ok, err := s.Discard("/r/a", b.Etag); !ok || err != nil {
		t.Fatalf("discard = %v, %v", ok, err)
	}
	if ok, err := s.Discard("/r/a", ""); ok || err != nil {
		t.Fatalf("discard of nothing = %v, %v; want false", ok, err)
	}
	s.Edit("/r/b", "/b", "x", "e")
	if ok, _ := s.Discard("/r/b", ""); !ok || s.Has("/r/b") {
		t.Fatal("discard without an etag drops whatever is held")
	}
}

// A text typed back to the file's holds nothing: Over gives the version it is typed over, to
// compare with, and Unchanged lets go of what the caller held, but never another tab's text.
func TestUnchanged(t *testing.T) {
	b := bus.New()
	sub := bus.Subscribe[Changed](b, 16)
	defer sub.Close()
	s := New(b)
	if base, err := s.Over("/r/a", "10.abc.1"); base != "10.abc.1" || err != nil {
		t.Fatalf("Over a file's etag = %q, %v", base, err)
	}
	if err := s.Unchanged("/r/a", "10.abc.1"); err != nil || s.Has("/r/a") {
		t.Fatalf("Unchanged with nothing held = %v, held %v", err, s.Has("/r/a"))
	}
	a, _ := s.Edit("/r/a", "/a", "typed", "10.abc.1")
	if base, err := s.Over("/r/a", a.Etag); base != "10.abc.1" || err != nil {
		t.Fatalf("Over the text held = %q, %v; want its base", base, err)
	}
	// Another tab's text is newer than what this one names: it stays.
	for _, behind := range []string{"10.abc.1", "10.abc.1~old1"} {
		if _, err := s.Over("/r/a", behind); !errors.Is(err, ErrBehind) {
			t.Errorf("Over %q = %v, want ErrBehind", behind, err)
		}
		if err := s.Unchanged("/r/a", behind); !errors.Is(err, ErrBehind) || !s.Has("/r/a") {
			t.Errorf("Unchanged %q = %v, want ErrBehind and the text kept", behind, err)
		}
	}
	if err := s.Unchanged("/r/a", a.Etag); err != nil || s.Has("/r/a") || s.Total() != 0 {
		t.Fatalf("Unchanged of the text held = %v, held %v, total %d", err, s.Has("/r/a"), s.Total())
	}
	// After a restart the text's etag still names the version it began on.
	if base, err := New(nil).Over("/r/a", a.Etag); base != "10.abc.1" || err != nil {
		t.Fatalf("Over a text's etag of another daemon = %q, %v", base, err)
	}
	var got []Changed
	for len(sub.C()) > 0 {
		got = append(got, <-sub.C())
	}
	if want := []Changed{{"/r/a", true}, {"/r/a", false}}; len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("events %+v, want %+v", got, want)
	}
}

func TestSaved(t *testing.T) {
	s := New(nil)
	a, _ := s.Edit("/r/a", "/a", "one", "e1")
	if s.Saved("/r/a", a.Etag, "e2") || s.Has("/r/a") {
		t.Fatal("the text that was written goes")
	}
	// Typed during the write: the newer text stays, over what was written.
	a, _ = s.Edit("/r/a", "/a", "one", "e2")
	b, _ := s.Edit("/r/a", "/a", "one more", a.Etag)
	if !s.Saved("/r/a", a.Etag, "e3") {
		t.Fatal("a newer text stays after a save of an older one")
	}
	if got, _ := s.Get("/r/a"); got.Etag != b.Etag || got.Base != "e3" || got.Text != "one more" {
		t.Fatalf("held %+v, want the newer text over e3", got)
	}
}

func TestLimits(t *testing.T) {
	s := New(nil)
	if _, err := s.Edit("/r/big", "/big", strings.Repeat("x", MaxText+1), ""); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("a text past MaxText = %v", err)
	}
	full := strings.Repeat("x", MaxText)
	var last Text
	for i := range MaxTotal / MaxText {
		var err error
		if last, err = s.Edit("/r/"+string(rune('a'+i%26))+string(rune('a'+i/26)), "", full, ""); err != nil {
			t.Fatalf("text %d: %v", i, err)
		}
	}
	if _, err := s.Edit("/r/one-more", "/one-more", "x", ""); !errors.Is(err, ErrFull) {
		t.Fatalf("past MaxTotal = %v, want ErrFull", err)
	}
	if len(s.List()) != MaxTotal/MaxText {
		t.Fatal("nothing held may go to make room")
	}
	// A text that is held may still shrink.
	if _, err := s.Edit(last.Path, "", "short", last.Etag); err != nil {
		t.Fatalf("a held text that shrinks = %v", err)
	}
	if s.Total() != MaxTotal-MaxText+len("short") {
		t.Fatalf("total %d", s.Total())
	}
}

func TestChangedOnlyWhenAFileGainsOrLoses(t *testing.T) {
	b := bus.New()
	sub := bus.Subscribe[Changed](b, 16)
	defer sub.Close()
	s := New(b)
	a, _ := s.Edit("/r/a", "/a", "secret one", "e")
	a, _ = s.Edit("/r/a", "/a", "secret two", a.Etag)
	s.Saved("/r/a", a.Etag, "e2")
	b2, _ := s.Edit("/r/b", "/b", "secret", "")
	s.Discard("/r/b", b2.Etag)
	var got []Changed
	for len(sub.C()) > 0 {
		got = append(got, <-sub.C())
	}
	want := []Changed{{"/r/a", true}, {"/r/a", false}, {"/r/b", true}, {"/r/b", false}}
	if len(got) != len(want) {
		t.Fatalf("events %+v, want %+v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("events %+v, want %+v", got, want)
		}
	}
}
