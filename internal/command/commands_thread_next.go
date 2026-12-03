package command

import (
	"context"
	"slices"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
)

// The next thread after a close (docs/notes/next-thread-after-close.md): the verbs that close a
// thread's tab (tab.close, thread.close, pane.close) or put a thread away (thread.archive,
// thread.snooze, thread.remove) take --next, the thread the window shows in its place when it
// was the last thread open in its space. The app picks it from the sidebar's order and sends it
// for its user's own closes only; without it a close does what it always did.

// nextThreadArg is --next.
var nextThreadArg = ArgSpec{
	Name: "next", Type: String, ID: ThreadID,
	Description: "When this closes the last thread open in its space: the thread that opens in its place (the GUI sets it)" + IDHelp,
}

// putAwayNext is a ThreadBackend whose put-aways do their layout part first, with next: an
// archive or a removal closes the thread's tab only when next takes its place (close_thread
// next_only), a snooze closes it as the snooze does (snooze_thread with next). The put-away's
// own op, which the daemon's glue runs after (the archive's ShellsGoing, a removal's or a
// snooze's event), then finds the tab gone, or does what it always did. Doing it first is what
// keeps the New thread composer from showing between the close and the next thread's open.
type putAwayNext struct {
	ThreadBackend
	l    layout
	next string
	keep bool
}

// withNext is b with its put-aways closing for next (putAwayNext); b itself without a next or
// a layout.
func withNext(b ThreadBackend, store layoutstore.Store, c Context, next string) ThreadBackend {
	if next == "" || store == nil {
		return b
	}
	return putAwayNext{ThreadBackend: b, l: layout{store: store}, next: next, keep: !c.FromUser()}
}

// open reports whether thread id's tab is open and the layout does not know it as snoozed: a
// put-away of anything else has no tab for next to replace.
func (p putAwayNext) open(id string) bool {
	st := p.l.store.Snapshot().State
	ts := st.Threads[id]
	return core.ThreadTab(st, id) != "" && (ts == nil || !ts.Snoozed)
}

func (p putAwayNext) closeFirst(ctx context.Context, id string) {
	if p.open(id) {
		// Refused or nothing to do: the put-away's own op closes the tab as it always did.
		_, _ = p.l.apply(ctx, &core.CloseThread{Thread: id, Next: p.next, NextOnly: true}, p.keep)
	}
}

// Archive implements ThreadBackend.
func (p putAwayNext) Archive(ctx context.Context, req *connect.Request[v1.ArchiveThreadRequest]) (*connect.Response[v1.ArchiveThreadResponse], error) {
	if req.Msg.GetArchived() {
		p.closeFirst(ctx, req.Msg.GetId())
	}
	return p.ThreadBackend.Archive(ctx, req)
}

// Remove implements ThreadBackend.
func (p putAwayNext) Remove(ctx context.Context, req *connect.Request[v1.RemoveThreadRequest]) (*connect.Response[v1.RemoveThreadResponse], error) {
	p.closeFirst(ctx, req.Msg.GetId())
	return p.ThreadBackend.Remove(ctx, req)
}

// Snooze implements ThreadBackend. A snooze that fails after its layout part wakes the thread
// in the layout again: its tab goes back where it was, beside the next thread.
func (p putAwayNext) Snooze(ctx context.Context, req *connect.Request[v1.SnoozeThreadRequest]) (*connect.Response[v1.SnoozeThreadResponse], error) {
	m := req.Msg
	id := m.GetId()
	if (m.GetUntil() == nil && !m.GetSave() && m.GetEvent() == nil) || !p.open(id) {
		return p.ThreadBackend.Snooze(ctx, req)
	}
	_, err := p.l.apply(ctx, &core.SnoozeThread{Thread: id, Next: p.next}, p.keep)
	res, serr := p.ThreadBackend.Snooze(ctx, req)
	if serr != nil && err == nil {
		_, _ = p.l.apply(context.WithoutCancel(ctx), &core.SetSnoozed{Thread: id}, p.keep)
	}
	return res, serr
}

// focusedLast is ids with the thread whose tab has the user's focus moved to the end: put away
// last, it is the one whose place next takes, with that focus (a bulk put-away).
func focusedLast(store layoutstore.Store, ids []string) []string {
	if store == nil {
		return ids
	}
	f := core.FocusedThread(store.Snapshot().State)
	i := slices.Index(ids, f)
	if i < 0 {
		return ids
	}
	return append(slices.Delete(slices.Clone(ids), i, i+1), f)
}

// nextMessage is what a close's message adds when a next thread took the place.
func nextMessage(r core.Result) string {
	if r.Next == "" {
		return ""
	}
	return "; thread " + r.Next + " opened in its place"
}
