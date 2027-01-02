package command

import (
	"context"
	"fmt"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// The undo of a thread's theme save, which its card in the thread draws: it lasts as long as what
// it puts back is kept (For below 0), and is offered only while the slot still shows the save's
// colours. Its one part is the slot's change (usertheme.Change): back to the theme it showed, with
// theme.set, or to the theme's colours from before, with theme.restore. Either verb hands the part
// to the theme store, which puts it back only while it still stands so (usertheme.Store.PutBack).

// themeSaveUndo is theme.save's Undo. Only a thread's save whose card has something to put back
// records it (themeChangeOf).
func themeSaveUndo(d ThemeDeps, set func() theme.Set) *Undo {
	return &Undo{
		Class: undo.Exact,
		For:   -1,
		Prepare: func(ctx context.Context, _ Context, a Args) (UndoPlan, error) {
			data, _, err := themeInput(a)
			if err != nil {
				return UndoPlan{}, err
			}
			f, err := theme.ParseFile(data)
			if err != nil {
				return UndoPlan{}, err
			}
			if themeSlot(ctx, d.Settings, f.Scheme) == f.ID {
				return UndoPlan{Label: "New colors for " + f.Name}, nil
			}
			return UndoPlan{Label: fmt.Sprintf("%s applied to %s", f.Name, f.Scheme)}, nil
		},
		Stands: func(ctx context.Context, p undo.Part) (undo.Where, string) {
			c, err := usertheme.ParseChange(p)
			if err != nil {
				return undo.Moved, err.Error()
			}
			if d.Themes == nil {
				return undo.Gone, "this daemon has no user themes"
			}
			return d.Themes.Snapshot().Stands(c, themeSlot(ctx, d.Settings, c.Scheme))
		},
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			c, err := usertheme.ParseChange(p)
			if err != nil {
				return UndoCall{}, err
			}
			if c.Previous == c.Theme {
				return UndoCall{Command: "theme.restore", Args: map[string]string{"theme": c.Theme, "version": c.Version}}, nil
			}
			return UndoCall{Command: "theme.set", Args: map[string]string{"theme": c.Previous}}, nil
		},
	}
}

// themeChangeOf is what a save of f changes in its scheme's slot, which showed before, and what
// its undo puts back: nil when it changes nothing there that a card could put back. It is worked
// out before the save, for the record that goes in before the act (undo.RecordPending), and is
// the same as the card's Undo (themeUndoOf) once the save is applied.
func themeChangeOf(apply bool, before string, was theme.File, existed bool, f theme.File) *usertheme.Change {
	switch {
	case before == "" || (!apply && before != f.ID):
		return nil
	case before != f.ID:
		return &usertheme.Change{Scheme: f.Scheme, Theme: f.ID, Paint: usertheme.Paint(f), Previous: before}
	case existed && !theme.SameColours(was, f):
		return &usertheme.Change{Scheme: f.Scheme, Theme: f.ID, Paint: usertheme.Paint(f), Previous: f.ID, Version: was.Version()}
	}
	return nil
}

// themeRecord writes the undo of c before the save's act, pending (undo.RecordPending). A record
// that cannot be written leaves the save without an undo, and says so.
func themeRecord(ctx context.Context, c *usertheme.Change) (warnings []string) {
	if c == nil {
		return nil
	}
	p, err := c.Part()
	if err == nil {
		err = undo.RecordPending(ctx, p)
	}
	if err != nil {
		return []string{"this cannot be undone: " + err.Error()}
	}
	return nil
}

// themeHappened ends the pending undo of the save (themeRecord) with what the act did: live when
// the slot shows the save's colours and the card has something to put back, gone else. It is the
// undo's id for the card, "" for none.
func themeHappened(ctx context.Context, c *usertheme.Change, applied bool, saved usertheme.Saved) string {
	if c == nil {
		return ""
	}
	if !applied || (c.Previous == c.Theme && saved.PreviousVersion != c.Version) {
		undo.Happened(ctx)
		return ""
	}
	done := *c
	done.Paint = usertheme.Paint(saved.File)
	p, err := done.Part()
	if err != nil {
		undo.Happened(ctx)
		return ""
	}
	undo.Happened(ctx, p)
	return undo.Recorded(ctx)
}

// undoingTheme is the change that ctx's call of theme.set or theme.restore puts back (undo.run),
// ok false for any other call.
func undoingTheme(ctx context.Context) (c usertheme.Change, ok bool, err error) {
	p, ok := UndoingIn(ctx)
	if !ok {
		return usertheme.Change{}, false, nil
	}
	c, err = usertheme.ParseChange(p)
	return c, err == nil, err
}

// themeSlot is the theme that scheme's slot names now, "" when the settings do not answer.
func themeSlot(ctx context.Context, b SettingsBackend, scheme string) string {
	res, err := b.Get(ctx)
	if err != nil {
		return ""
	}
	return res.GetValues()[themeSlotKey[scheme]]
}

// themeSlots are the settings' slots as a way back reads and writes them (usertheme.Slots): a
// write only while the slot still shows what the save left there.
type themeSlots struct {
	ctx context.Context
	b   SettingsBackend
}

func (s themeSlots) Slot(scheme string) string { return themeSlot(s.ctx, s.b, scheme) }

func (s themeSlots) SetSlotIf(scheme, want, to string) error {
	_, err := s.b.UpdateIf(s.ctx, themeSlotKey[scheme], want, to)
	if connect.CodeOf(err) == connect.CodeAborted {
		return fmt.Errorf("%w: %w", usertheme.ErrSlotMoved, err)
	}
	return err
}
