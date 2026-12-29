// Package unsaved holds the text that the user typed in the app's editor and has not saved, so
// that it outlives the window: a reload, a crash of the window and a close of it, for as long as
// the daemon runs. It is kept in memory only, because an edited file is often a secret: never on
// disk, in a log, in an error or in an event. Whoever asks whether a file has unsaved text learns
// only that (Has); its text goes to a plugin's view of the file's own File tab alone
// (internal/pageop file_unsaved.go).
//
// One file, by where its symlinks lead, has one text, whichever tabs show it. Each hand-in gets
// an etag, and the next one has to name it, so that of two tabs typed in at once the one that is
// behind is refused, and that tab says so. Nothing is dropped to make room: a text past the
// limits is refused, and the window keeps it.
package unsaved

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

const (
	// MaxText is the most one file's text may be: what the editor edits (fsx.MaxWriteBytes).
	MaxText = 1 << 20
	// MaxTotal is the most all of them may be together, which is 64 files at the most each.
	MaxTotal = 64 << 20
)

var (
	// ErrBehind: the hand-in names a text that is no longer the one held. Another tab handed in
	// newer text of the file, or it was saved or dropped since.
	ErrBehind = errors.New("newer unsaved text is held")
	// ErrTooLarge: one text is past MaxText.
	ErrTooLarge = errors.New("too large")
	// ErrFull: holding it would take the texts past MaxTotal.
	ErrFull = errors.New("full")
)

// Changed is published when a file gains unsaved text or loses it: not for each hand-in, and
// never with the text. Path is where the file's symlinks lead.
type Changed struct {
	Path string
	Held bool
}

// Text is a file's unsaved text.
type Text struct {
	// Path is where the file's symlinks lead: the key.
	Path string
	// Asked is the path as the last hand-in gave it.
	Asked string
	Text  string
	// Etag stands for this text. The next hand-in names it.
	Etag string
	// Base is the etag of the file on disk that the text was typed over, "" for a file that was
	// not there. A save replaces only that file.
	Base string
	// At is the last hand-in.
	At time.Time
}

// Entry is a Text without its text, for a list.
type Entry struct {
	Path, Asked, Etag, Base string
	Size                    int
	At                      time.Time
}

// Store holds the texts. The zero value is not usable: New.
type Store struct {
	bus *bus.Bus
	now func() time.Time
	// run tells this daemon's etags from those of one before it.
	run string

	mu    sync.Mutex
	texts map[string]*Text
	total int
	seq   uint64
}

// New is an empty store that publishes Changed on b (nil publishes nothing).
func New(b *bus.Bus) *Store {
	var r [4]byte
	_, _ = rand.Read(r[:])
	return &Store{bus: b, now: time.Now, run: hex.EncodeToString(r[:]), texts: map[string]*Text{}}
}

// The etag of a text is its base, a tilde, and a mark of its own: one that a daemon gave keeps
// its base after a restart, when the window hands its text in again. A file's etag has no tilde
// (fsx.RevisionOf).
const etagMark = "~"

// baseOf is the base a text's etag carries; ok is false for a file's etag or none.
func baseOf(etag string) (base string, ok bool) {
	base, _, ok = strings.Cut(etag, etagMark)
	return base, ok
}

// IsTextEtag reports whether etag is a text's (Edit gave it) rather than a file's.
func IsTextEtag(etag string) bool {
	_, ok := baseOf(etag)
	return ok
}

// Edit holds text as path's unsaved text (real: where its symlinks lead; asked: as given). etag
// is what the text was typed over: the etag the last Edit of this file gave, or for a first
// hand-in the etag of the file on disk ("" for none). A text's etag of a text no longer held is a
// first hand-in too, over the file it began on: so a window hands in again what it had after
// the daemon restarted, or after another tab saved. It returns the text as held, with its new
// etag. ErrBehind when another text is held, ErrTooLarge and ErrFull past the limits.
func (s *Store) Edit(real, asked, text, etag string) (Text, error) {
	if len(text) > MaxText {
		return Text{}, ErrTooLarge
	}
	s.mu.Lock()
	held := s.texts[real]
	base, err := over(held, etag)
	if err != nil {
		s.mu.Unlock()
		return Text{}, err
	}
	was := 0
	if held != nil {
		was = len(held.Text)
	}
	if s.total-was+len(text) > MaxTotal {
		s.mu.Unlock()
		return Text{}, ErrFull
	}
	s.seq++
	t := &Text{Path: real, Asked: asked, Text: text, Base: base, At: s.now(),
		Etag: base + etagMark + s.run + strconv.FormatUint(s.seq, 36)}
	s.texts[real] = t
	s.total += len(text) - was
	out := *t
	s.mu.Unlock()
	if held == nil {
		s.publish(real, true)
	}
	return out, nil
}

// over is the base of a hand-in over etag while held is held: the etag of the file on disk that
// its text is typed over. ErrBehind when held is another text.
func over(held *Text, etag string) (string, error) {
	switch {
	case held != nil && etag == held.Etag:
		return held.Base, nil
	case held != nil:
		return "", ErrBehind
	}
	if b, ok := baseOf(etag); ok {
		return b, nil
	}
	return etag, nil
}

// Over is the base that a hand-in over etag would have, as Edit takes it: the etag of the file
// on disk that its text is typed over, "" for a file that was not there. ErrBehind when another
// text is held.
func (s *Store) Over(real, etag string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return over(s.texts[real], etag)
}

// Unchanged is a hand-in over etag of text that is the file's own, as it was in the version that
// the text is typed over (Over): there is nothing unsaved to hold. A text that etag names goes,
// as the user typed it back to the file's. ErrBehind when another text is held, which stays.
func (s *Store) Unchanged(real, etag string) error {
	s.mu.Lock()
	held := s.texts[real]
	switch {
	case held == nil:
		s.mu.Unlock()
		return nil
	case etag != held.Etag:
		s.mu.Unlock()
		return ErrBehind
	}
	s.drop(real, held)
	s.mu.Unlock()
	s.publish(real, false)
	return nil
}

// Discard drops path's text: only while it is etag's, when etag is given, so that a tab drops
// what it handed in and not another's newer text (ErrBehind). False when none was held.
func (s *Store) Discard(real, etag string) (bool, error) {
	s.mu.Lock()
	held := s.texts[real]
	switch {
	case held == nil:
		s.mu.Unlock()
		return false, nil
	case etag != "" && etag != held.Etag:
		s.mu.Unlock()
		return false, ErrBehind
	}
	s.drop(real, held)
	s.mu.Unlock()
	s.publish(real, false)
	return true, nil
}

// Saved is told that the text with etag was written, and the file has the etag written now. The
// text goes; a newer one, handed in during the write, stays, typed over what was written. It
// reports whether a text is still held.
func (s *Store) Saved(real, etag, written string) (held bool) {
	s.mu.Lock()
	t := s.texts[real]
	switch {
	case t == nil:
		s.mu.Unlock()
		return false
	case t.Etag != etag:
		t.Base = written
		s.mu.Unlock()
		return true
	}
	s.drop(real, t)
	s.mu.Unlock()
	s.publish(real, false)
	return false
}

// drop forgets t; s.mu is held.
func (s *Store) drop(real string, t *Text) {
	delete(s.texts, real)
	s.total -= len(t.Text)
}

// Get is path's text.
func (s *Store) Get(real string) (Text, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.texts[real]
	if t == nil {
		return Text{}, false
	}
	return *t, true
}

// Has reports whether path has unsaved text.
func (s *Store) Has(real string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.texts[real] != nil
}

// List is every file with unsaved text, without the texts, by path.
func (s *Store) List() []Entry {
	s.mu.Lock()
	out := make([]Entry, 0, len(s.texts))
	for _, t := range s.texts {
		out = append(out, Entry{Path: t.Path, Asked: t.Asked, Etag: t.Etag, Base: t.Base, Size: len(t.Text), At: t.At})
	}
	s.mu.Unlock()
	slices.SortFunc(out, func(a, b Entry) int { return strings.Compare(a.Path, b.Path) })
	return out
}

// Total is how much all the texts are together, in bytes.
func (s *Store) Total() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.total
}

func (s *Store) publish(real string, held bool) {
	if s.bus != nil {
		bus.Publish(s.bus, Changed{Path: real, Held: held})
	}
}
