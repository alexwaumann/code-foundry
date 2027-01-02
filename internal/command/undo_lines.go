package command

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What a thread, or a plugin's page in a thread's tab, does by its own act with an undo shows in
// that thread under the turn's reply, with its Undo for the user: a line of a changes item
// (internal/store/thread changes.go). The user's own acts, a page's after their click too, keep
// the toast instead. The registry puts the line there for every command with an undo, so that no
// command needs to know of it, before the call answers, so that a page reads it with its write.

// UndoLines shows changes in threads (*thread.Manager).
type UndoLines interface {
	ShowChange(ctx context.Context, thread string, c thread.ChangeLine) error
	MarkUndo(ctx context.Context, undoID string, undone bool, note string) error
}

// SetUndoLines is where the registry shows the changes that threads and pages make; none shows
// nothing. Call it before the first Invoke.
func (r *Registry) SetUndoLines(l UndoLines) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines = l
}

func (r *Registry) undoLines() UndoLines {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.lines
}

// lineThread is the thread that shows the change of c's call whose undo is principal's: a thread's
// own, a plugin page's tab's; "" for the user's, whose toast shows it, a search's, and a plugin's
// act in no thread's tab, which the palette's Undo… has.
func (c Context) lineThread(principal string) string {
	if t, ok := undo.ThreadOf(principal); ok {
		return t
	}
	if c.Plugin != "" && principal == undo.PluginPrincipal(c.Plugin) {
		return c.PageThread
	}
	return ""
}

// showChange puts u, which eff's call of c made, in the thread that shows it.
func (r *Registry) showChange(ctx context.Context, eff Context, u undo.Undo) {
	lines := r.undoLines()
	t := eff.lineThread(u.Principal)
	if lines == nil || t == "" {
		return
	}
	ch := thread.ChangeLine{UndoID: u.ID, Command: u.Command, Label: u.Label, Loses: u.Loses, MadeAt: u.CreatedAt, ExpiresAt: u.ExpiresAt}
	if !eff.Agent {
		ch.Page = eff.PageName
	}
	// The change is made: a thread that is gone since has nowhere to show it, and the palette's
	// Undo… still has it.
	if err := lines.ShowChange(context.WithoutCancel(ctx), t, ch); err != nil && !errors.Is(err, thread.ErrNotFound) {
		r.log.Warn("change not shown in its thread", "undo", u.ID, "thread", t, "err", err)
	}
}

// noteUndo tells the line of u what its run put back, where it did not put back everything; a
// run that did is marked undone by the undo store (undo.Manager.OnUndone), whoever ran it.
func (r *Registry) noteUndo(ctx context.Context, u undo.Undo, ran pageapi.UndoRan) {
	lines := r.undoLines()
	if lines == nil || len(ran.Refused) == 0 || !undo.ShownInThread(u.Principal) {
		return
	}
	if err := lines.MarkUndo(context.WithoutCancel(ctx), u.ID, false, lineNote(ran)); err != nil && !errors.Is(err, thread.ErrNotFound) {
		r.log.Warn("undo's line not told", "undo", u.ID, "err", err)
	}
}

// lineNote is what a line says of a run that did not put back everything: what it left as it is
// and why, as the refusals word it, and that it may be tried again where the undo kept a part.
func lineNote(ran pageapi.UndoRan) string {
	var why []string
	for _, f := range ran.Refused {
		if !slices.Contains(why, f.Error) {
			why = append(why, f.Error)
		}
	}
	note := "Left as it is: " + strings.Join(why, "; ")
	if len(ran.Done) == 0 {
		note = "Nothing put back: " + strings.Join(why, "; ")
	}
	return note
}

// changesThreads is Page.Changes with thread.read, for a command with an undo: a thread's or a
// page's own call of it shows its change in a thread (showChange), which the page reads with its
// write. Added here, for every command with an undo, rather than by each.
func changesThreads(changes []string) []string {
	if slices.Contains(changes, "thread.read") {
		return changes
	}
	out := append(slices.Clone(changes), "thread.read")
	slices.Sort(out)
	return out
}

// changesLine is a changes item as thread read prints it, on one line: each change, with its undo
// while it may still be used, or what became of it.
func changesLine(c *v1.ChangesItem) string {
	parts := make([]string, 0, len(c.GetEntries()))
	for _, e := range c.GetEntries() {
		p := oneLineText(e.GetLabel())
		switch {
		case e.GetUndone():
			p += " (undone)"
		case e.GetNote() != "":
			p += " (" + oneLineText(e.GetNote()) + ")"
		default:
			p += " (undo " + e.GetUndoId() + ")"
		}
		if e.GetPage() != "" {
			p += " from the page " + oneLineText(e.GetPage())
		}
		parts = append(parts, p)
	}
	out := fmt.Sprintf("changes: %s", strings.Join(parts, "; "))
	if n := c.GetDropped(); n > 0 {
		out += fmt.Sprintf("; and %d older", n)
	}
	return out
}
