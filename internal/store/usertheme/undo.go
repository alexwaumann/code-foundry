package usertheme

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// Change is what a theme save changed in a slot, as its undo keeps it (theme.save's Undo): the
// slot of Scheme showed Previous before, and the save left it on Theme painted Paint. Previous is
// another theme, or Theme itself when the save recoloured the theme the slot showed: Version is
// then that theme's version from before, kept in its history.
type Change struct {
	Scheme   string `json:"scheme"`
	Theme    string `json:"theme"`
	Paint    string `json:"paint"`
	Previous string `json:"previous"`
	Version  string `json:"version,omitempty"`
}

// Part is c as an undo's part, named by the theme the save left in the slot.
func (c Change) Part() (undo.Part, error) {
	data, err := json.Marshal(c)
	if err != nil {
		return undo.Part{}, fmt.Errorf("themes: undo part of %s: %w", c.Theme, err)
	}
	return undo.Part{ID: c.Theme, Data: data}, nil
}

// ParseChange is the Change of an undo's part.
func ParseChange(p undo.Part) (Change, error) {
	var c Change
	if err := json.Unmarshal(p.Data, &c); err != nil {
		return Change{}, fmt.Errorf("themes: the undo part %s does not read: %w", p.ID, err)
	}
	if c.Theme == "" || c.Previous == "" || c.Paint == "" || (c.Scheme != theme.SchemeDark && c.Scheme != theme.SchemeLight) {
		return Change{}, fmt.Errorf("themes: the undo part %s is not a theme change", p.ID)
	}
	return c, nil
}

// own reports whether c recoloured the theme the slot showed, rather than moving the slot.
func (c Change) own() bool { return c.Previous == c.Theme }

// Paint is what f looks like, the colours alone: a rename or another pair does not change it.
func Paint(f theme.File) string {
	sum := sha256.Sum256(theme.File{Scheme: f.Scheme, Base: f.Base, Overrides: f.Overrides}.Marshal())
	return hex.EncodeToString(sum[:16])
}

// Stands is how the slot and the themes stand beside c, with the slot showing slot now:
//   - AsBefore: the slot shows what it showed before the save again (undone, by any means);
//   - Gone: the saved theme was deleted, or what c puts back is no longer there (the theme
//     deleted, the version dropped from the history): it cannot stand again;
//   - Moved: the slot shows another theme, the saved theme has other colours now, or the file
//     of either theme is there but does not load (edited by hand, half written): it may again;
//   - AsLeft: the slot shows the save's colours, and what c puts back is there.
//
// why says it as the user reads it, "" for AsLeft.
func (s *Snapshot) Stands(c Change, slot string) (undo.Where, string) {
	name := func(id string) string {
		if t, ok := s.set.ByID(id); ok {
			return t.Name
		}
		return id
	}
	cur, ok := s.Get(c.Theme)
	// A file that is there but does not load is not gone: a fix brings it back.
	broken := func(id string) (string, bool) {
		is, bad := s.Issue(id)
		return fmt.Sprintf("%s does not load now: %s", id, is.Message), bad
	}
	switch {
	case c.own() && ok && slot == c.Theme && cur.Version() == c.Version:
		return undo.AsBefore, name(c.Theme) + " has its previous colors again"
	case !c.own() && slot == c.Previous:
		return undo.AsBefore, fmt.Sprintf("the %s theme is %s again", c.Scheme, name(c.Previous))
	case !ok:
		if why, bad := broken(c.Theme); bad {
			return undo.Moved, why
		}
		return undo.Gone, c.Theme + " was deleted"
	case slot != c.Theme:
		return undo.Moved, fmt.Sprintf("the %s theme is %s now", c.Scheme, name(slot))
	case Paint(cur) != c.Paint:
		return undo.Moved, "the colors of " + name(c.Theme) + " changed since"
	case c.own() && !s.HasVersion(c.Theme, c.Version):
		return undo.Gone, fmt.Sprintf("the previous colors of %s are no longer kept", name(c.Theme))
	case !c.own() && !s.set.Valid(c.Previous, c.Scheme):
		if why, bad := broken(c.Previous); bad {
			return undo.Moved, why
		}
		return undo.Gone, name(c.Previous) + " was deleted"
	}
	return undo.AsLeft, ""
}

// ErrSlotMoved is a slot that no longer shows what a way back expects (Slots.SetSlotIf).
var ErrSlotMoved = errors.New("the slot changed since")

// Slots is what a way back reads and writes of the settings: the theme a scheme's slot shows,
// and a write of it only while it shows want (the settings store's UpdateIf), which refuses a
// slot changed since (ErrSlotMoved, or any error wrapping it).
type Slots interface {
	Slot(scheme string) string
	SetSlotIf(scheme, want, to string) error
}

// PutBack puts back what c changed, only while it still stands as the save left it (Stands), in
// one step under the store's lock: the slot back on the theme it showed (Slots.SetSlotIf, which
// refuses a slot changed meanwhile), or the theme's colours from before (its kept version, which
// restored then is). A change that stands as before is done, with nothing to do (done false). One
// that moved on is refused with undo.ErrMoved, and one whose theme or version is gone with
// ErrNotFound; both leave everything as it is.
func (s *Store) PutBack(c Change, slots Slots) (restored Saved, done bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch w, why := s.Snapshot().Stands(c, slots.Slot(c.Scheme)); w {
	case undo.AsBefore:
		return Saved{}, false, nil
	case undo.Moved:
		return Saved{}, false, fmt.Errorf("%w: %s", undo.ErrMoved, why)
	case undo.Gone:
		return Saved{}, false, fmt.Errorf("%w: %s", ErrNotFound, why)
	}
	if !c.own() {
		switch err := slots.SetSlotIf(c.Scheme, c.Theme, c.Previous); {
		case errors.Is(err, ErrSlotMoved):
			return Saved{}, false, fmt.Errorf("%w: %w", undo.ErrMoved, err)
		case err != nil:
			return Saved{}, false, err
		}
		return Saved{}, true, nil
	}
	// The slot is read, not held, here: a slot moved this instant leaves the colours put back on
	// a theme no slot shows, and overwrites nothing of the other change.
	restored, err = s.restoreLocked(c.Theme, c.Version)
	if err != nil {
		return Saved{}, false, err
	}
	return restored, true, nil
}
