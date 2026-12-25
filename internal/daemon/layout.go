package daemon

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/internal/termsave"
)

// The glue between the thread and terminal stores and the layout store
// (docs/ARCHITECTURE.md). The layout store never looks at threads or terminals; this file
// turns their events into layout ops, and the layout's commits into what they mean for
// terminals:
//
//   - A new thread joins its creator's space, else the current space. (A user's thread sent
//     from a composer tab takes the composer's place: thread.new --compose applies that.)
//     An unarchived thread joins the current space.
//   - Preview tabs: a thread unarchived, woken (the user's message wakes it too), renamed
//     or pinned keeps its preview tab (keep_tab).
//   - A thread snoozed (in either form): snooze_thread closes its tab and linked tabs as
//     closing its tab does, their terminals running on, and marks it snoozed, so a tab opened
//     while it is snoozed opens without its set. When it wakes (set_snoozed) its tab goes
//     back where the snooze closed it, with its set (the commit's Fresh and FreshQuick start
//     shells as any restore's do: a layout saved before this may still hold terminals a
//     snooze ended).
//   - A thread being archived or removed (thread.Options.ShellsGoing, called before its
//     shells go): archive_thread.
//   - A removed thread: archive_thread, which drops whatever the layout still has of it.
//   - A terminal removed (a shell is removed as soon as it exits): its tab closes and a thread
//     forgets it (drop_terminal). A thread's quick terminal removed: the quick terminal is
//     drawn closed (set_quick). A shell labelled replaces=<old> (terminal.new --replace): the old
//     terminal's tab follows it (replace_terminal).
//   - A commit that closed terminal tabs by themselves (Result.Closed) or ended a thread's
//     terminals (Result.Ended): those terminals end. Tabs closed with their thread
//     (Result.Kept) keep theirs running. A commit that restored fresh shells (Result.Fresh,
//     a terminal's tab reopened from the reopen history, or one an older build's snooze
//     ended): a new shell for
//     each, in its thread's checkout or, for a free terminal, the home directory, and the tab
//     follows it. A commit that opened a quick terminal an older build's snooze ended
//     (Result.FreshQuick): a new quick shell for its thread.
//
// The glue's own ops carry no client id. A sweep at start and every layoutSweepEvery drops
// what the layout holds of terminals that are gone, for the terminal events the bus dropped.
// After a restart every terminal is gone: a shell the layout held comes back as a fresh shell
// in the folder it was last in instead (layout_restore.go), and waits for it unswept. The sweep, like a terminal's removal, judges only what
// the layout held after the last commit the glue acted on: a tab a later commit restored
// still names its old, ended terminal until the glue starts its fresh shell, and is judged
// after that.
//
// The bus drops an event for a subscriber whose buffer is full and counts the drop. When the
// layout or thread subscription has dropped one, the glue catches up from the stores'
// snapshots (resync): what the missed layout commits did to terminals (from the state after
// the last commit it acted on to the state now), and every thread it has not placed.

// layoutSweepEvery is how often the glue re-checks the layout's terminals.
const layoutSweepEvery = 60 * time.Second

// layoutGlueOptions configures startLayoutGlue. Every field but Log, Shell, SweepEvery,
// Buffer, Saves and SaveDelay is required.
type layoutGlueOptions struct {
	Log       *slog.Logger
	Layout    layoutstore.Store
	Terminals terminal.Store
	// Threads is the thread store's snapshot now.
	Threads func() *thread.Snapshot
	// Bus carries thread.Event and layoutstore.Event.
	Bus *bus.Bus
	// Shell is the argv of a fresh shell. Default: $SHELL -l.
	Shell func() []string
	// SweepEvery is the sweep interval. Default layoutSweepEvery.
	SweepEvery time.Duration
	// Buffer is the buffer of the thread and layout subscriptions. Default 256.
	Buffer int
	// Saves keeps the shells' folders and foreground commands for a restart
	// (layout_restore.go). Nil: nothing is saved, and after a restart nothing comes back.
	Saves shellSaves
	// SaveDelay is how long after a change the shells' facts are written. Default saveDelay.
	SaveDelay time.Duration
}

type layoutGlue struct {
	opts   layoutGlueOptions
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
	// labels are each terminal's labels as last seen: a removal names only the id.
	labels map[string]map[string]string
	// seen is, for each thread seen, what the glue last saw of it: a thread not in it is
	// new, one whose archived goes from true to false was unarchived.
	seen map[string]threadSeen
	// prev is the layout state after the last commit the glue acted on, and prevRev that
	// commit's rev once a resync set it: a commit at or below it is covered already.
	prev    *core.State
	prevRev uint64
	// layoutDrops and threadDrops are the drops of each subscription already caught up on.
	layoutDrops, threadDrops uint64
	// waiting are terminals the layout holds that are gone, and waitingQuick threads whose
	// quick terminal is drawn open with no shell, seen before the glue acted on the commit
	// that put them there (prev does not have them): a terminal tab restored as a fresh
	// shell, or a quick terminal brought back, waiting for that shell. They are judged again
	// once the glue has acted on the commits after them (settle).
	waiting      map[string]bool
	waitingQuick map[string]bool
	// pending are the held terminals a previous daemon took with it whose tabs wait for a fresh
	// shell, by old terminal id, and pendingQuick the open quick terminals that do, by thread
	// (layout_restore.go). written is what the terminal_restore table holds; saveC fires when
	// it is due a write.
	pending, pendingQuick map[string]termsave.Shell
	written               map[string]termsave.Shell
	saveTimer             *time.Timer
	saveC                 <-chan time.Time

	terms        <-chan terminal.Event
	threadEvents *bus.Subscription[thread.Event]
	layoutEvents *bus.Subscription[layoutstore.Event]
	// asked are the waits of caughtUp: each is closed once the loop has done its part.
	asked chan chan struct{}
}

// startLayoutGlue starts the glue's loop, until its stop.
func startLayoutGlue(ctx context.Context, opts layoutGlueOptions) (*layoutGlue, error) {
	g, err := newLayoutGlue(ctx, opts)
	if err != nil {
		return nil, err
	}
	g.sweep()
	g.syncSnoozed()
	g.restoreShown(true)
	g.save(g.ctx)
	g.wg.Go(g.run)
	return g, nil
}

// newLayoutGlue subscribes the glue and reads the stores' state, without the start sweep or
// the loop (startLayoutGlue runs both; a test drives the glue's steps in its own order).
func newLayoutGlue(ctx context.Context, opts layoutGlueOptions) (*layoutGlue, error) {
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	if opts.Shell == nil {
		opts.Shell = loginShell
	}
	if opts.SweepEvery <= 0 {
		opts.SweepEvery = layoutSweepEvery
	}
	if opts.Buffer <= 0 {
		opts.Buffer = 256
	}
	if opts.SaveDelay <= 0 {
		opts.SaveDelay = saveDelay
	}
	g := &layoutGlue{
		opts: opts, labels: map[string]map[string]string{}, seen: map[string]threadSeen{},
		waiting: map[string]bool{}, waitingQuick: map[string]bool{},
		pending: map[string]termsave.Shell{}, pendingQuick: map[string]termsave.Shell{},
		asked: make(chan chan struct{}),
	}
	g.ctx, g.cancel = context.WithCancel(ctx)
	// Subscribe before reading the state, so nothing between the two is missed.
	terms, err := opts.Terminals.Watch(g.ctx)
	if err != nil {
		g.cancel()
		return nil, err
	}
	g.terms = terms
	g.threadEvents = bus.Subscribe[thread.Event](opts.Bus, opts.Buffer)
	g.layoutEvents = bus.Subscribe[layoutstore.Event](opts.Bus, opts.Buffer)
	for _, t := range opts.Terminals.List(g.ctx) {
		g.labels[t.ID] = t.Labels
	}
	if snap := opts.Threads(); snap != nil {
		for _, t := range snap.Threads {
			g.seen[t.ID] = seenOf(t)
		}
	}
	g.prev = opts.Layout.Snapshot().State
	g.loadSaved()
	return g, nil
}

// run is the glue's loop, until its context ends.
func (g *layoutGlue) run() {
	defer g.threadEvents.Close()
	defer g.layoutEvents.Close()
	tick := time.NewTicker(g.opts.SweepEvery)
	defer tick.Stop()
	for {
		select {
		case <-g.ctx.Done():
			return
		case <-tick.C:
			g.resync()
			g.sweep()
			g.restoreShown(false)
			g.save(g.ctx)
		case ev, ok := <-g.terms:
			if !ok {
				return
			}
			g.terminalEvent(ev)
			g.markDirty()
		case ev := <-g.threadEvents.C():
			g.threadEvent(ev)
			g.resync()
		case done := <-g.asked:
			for range len(g.threadEvents.C()) {
				g.threadEvent(<-g.threadEvents.C())
			}
			g.resync()
			close(done)
		case ev := <-g.layoutEvents.C():
			g.commit(ev)
			g.resync()
			g.restoreShown(false)
			g.markDirty()
		case <-g.saveC:
			g.save(g.ctx)
		}
	}
}

// caughtUp returns when the layout shows what the threads' changes until now mean for it, such as
// the tabs that a snooze closes, or when ctx is over.
func (g *layoutGlue) caughtUp(ctx context.Context) {
	done := make(chan struct{})
	select {
	case g.asked <- done:
	case <-ctx.Done():
		return
	case <-g.ctx.Done():
		return
	}
	select {
	case <-done:
	case <-ctx.Done():
	case <-g.ctx.Done():
	}
}

// stop ends the glue and waits for terminals it is ending (they end with its context), then
// writes the shells' facts as they are now: the daemon stops the glue before its terminals.
func (g *layoutGlue) stop() {
	g.cancel()
	g.wg.Wait()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(g.ctx), 5*time.Second)
	defer cancel()
	g.save(ctx)
}

// loginShell is the user's login shell, as terminal.new starts it.
func loginShell() []string {
	sh := os.Getenv("SHELL")
	if sh == "" {
		sh = "/bin/zsh"
	}
	return []string{sh, "-l"}
}

// apply runs one of the glue's ops; a failure is logged, never fatal.
func (g *layoutGlue) apply(op core.Op) (layoutstore.Commit, bool) {
	return applyLayout(g.ctx, g.opts.Log, g.opts.Layout, op)
}

func applyLayout(ctx context.Context, log *slog.Logger, l layoutstore.Store, op core.Op) (layoutstore.Commit, bool) {
	c, err := l.Apply(ctx, op, layoutstore.ApplyOptions{})
	if err != nil {
		if !errors.Is(err, layoutstore.ErrClosed) && ctx.Err() == nil {
			log.Warn("layout: apply", "op", op.OpName(), "err", err)
		}
		return c, false
	}
	return c, true
}

func (g *layoutGlue) state() *core.State { return g.opts.Layout.Snapshot().State }

// threadEvent places new threads and unarchived ones, and drops what the layout has of a
// removed one.
func (g *layoutGlue) threadEvent(ev thread.Event) {
	switch e := ev.(type) {
	case thread.Updated:
		t := e.Thread
		was, seen := g.seen[t.ID]
		now := seenOf(t)
		g.seen[t.ID] = now
		switch {
		case t.Removing || t.Owner != "":
			// going, or someone else's (a plugin's): not in any space's list
			return
		case !seen:
			g.joinSpace(t, true)
		case was.archived && !now.archived:
			g.joinSpace(t, false)
		}
		if seen && was.keeps(now) {
			g.keepPreview(t.ID)
		}
		if ts := g.state().Threads[t.ID]; seen && !was.snoozed && now.snoozed && (ts == nil || !ts.Snoozed) {
			// Snoozed just now: its tabs close as a close of its tab closes them, their
			// terminals running on.
			g.apply(&core.SnoozeThread{Thread: t.ID})
		}
		if ts := g.state().Threads[t.ID]; now.snoozed != (ts != nil && ts.Snoozed) {
			g.syncThreadSnoozed(t.ID)
		}
	case thread.Removed:
		delete(g.seen, e.ID)
		g.apply(&core.ArchiveThread{Thread: e.ID})
	}
}

// threadSeen is what the glue remembers of a thread between its events.
type threadSeen struct {
	archived, snoozed, pinned bool
	name                      string
}

func seenOf(t thread.Thread) threadSeen {
	return threadSeen{archived: !t.ArchivedAt.IsZero(), snoozed: t.Snoozed(), pinned: t.Pinned, name: t.Name}
}

// keeps reports whether going from s to now keeps the thread's preview tab: it was
// unarchived or woke (a sent message does both), or it was renamed or pinned.
func (s threadSeen) keeps(now threadSeen) bool {
	return (s.archived && !now.archived) || (s.snoozed && !now.snoozed) || s.name != now.name || s.pinned != now.pinned
}

// keepPreview keeps thread's tab when it is a preview.
func (g *layoutGlue) keepPreview(thread string) {
	if previewOpen(g.state(), thread) {
		g.apply(&core.KeepTab{Thread: thread})
	}
}

// previewOpen reports whether thread's tab is open as a preview.
func previewOpen(st *core.State, thread string) bool {
	for _, sp := range st.Spaces {
		for _, p := range core.Panes(sp.Root) {
			for _, tb := range p.Tabs {
				if tb.Kind == "thread" && tb.Thread == thread {
					return tb.Preview
				}
			}
		}
	}
	return false
}

// syncThreadSnoozed tells the layout whether thread is snoozed when it holds otherwise, by
// the thread store's state now (an event may be older than a snooze the layout already
// marked): a thread woken is woken in the layout (set_snoozed: its set comes back when its
// tab is open), and a thread snoozed the layout does not know of (snoozed by an older build)
// is marked.
func (g *layoutGlue) syncThreadSnoozed(id string) {
	snap := g.opts.Threads()
	if snap == nil {
		return
	}
	t, ok := snap.Thread(id)
	if !ok || t.Removing {
		return
	}
	ts := g.state().Threads[id]
	marked := ts != nil && ts.Snoozed
	if snoozed := t.Snoozed(); snoozed != marked {
		g.apply(&core.SetSnoozed{Thread: id, Snoozed: snoozed})
	}
}

// syncSnoozed is syncThreadSnoozed for every thread the layout or the thread store holds:
// at start, a thread that woke while the daemon was down, or was snoozed by an older build.
func (g *layoutGlue) syncSnoozed() {
	snap := g.opts.Threads()
	if snap == nil {
		return
	}
	ids := map[string]bool{}
	for _, t := range snap.Threads {
		if t.Snoozed() {
			ids[t.ID] = true
		}
	}
	for id, ts := range g.state().Threads {
		if ts.Snoozed {
			ids[id] = true
		}
	}
	for id := range ids {
		if _, ok := snap.Thread(id); !ok {
			continue // gone: archive_thread forgets it when its removal is seen
		}
		g.syncThreadSnoozed(id)
	}
}

// joinSpace moves thread t to the space it belongs in now: a new thread (created) to its
// creator's space, else to the current space; an unarchived one to the current space. A new
// thread the layout already knows (thread.new --compose placed it) stays where it is, and so
// does an unarchived one whose tab is open (opened while archived, it lives where it opened).
func (g *layoutGlue) joinSpace(t thread.Thread, created bool) {
	st := g.state()
	if (created && st.Threads[t.ID] != nil) || threadOpen(st, t.ID) {
		return
	}
	to := st.CurrentSpace
	if created && t.CreatedBy != "" {
		to = st.SpaceOf(t.CreatedBy)
	}
	if to == st.SpaceOf(t.ID) {
		return
	}
	g.apply(&core.MoveThreadToSpace{Thread: t.ID, Space: to})
}

// threadOpen reports whether thread has its tab open.
func threadOpen(st *core.State, thread string) bool {
	for _, sp := range st.Spaces {
		for _, p := range core.Panes(sp.Root) {
			for _, tb := range p.Tabs {
				if tb.Kind == "thread" && tb.Thread == thread {
					return true
				}
			}
		}
	}
	return false
}

// terminalEvent follows a reset shell with its old tab, and drops a terminal that went away.
func (g *layoutGlue) terminalEvent(ev terminal.Event) {
	if t := ev.Updated; t != nil {
		_, seen := g.labels[t.ID]
		g.labels[t.ID] = t.Labels
		if old := t.Labels[termlabel.Replaces]; !seen && old != "" && core.Holds(g.state(), old) {
			g.apply(&core.ReplaceTerminal{Old: old, New: t.ID})
		}
		return
	}
	id := ev.RemovedID
	labels := g.labels[id]
	delete(g.labels, id)
	g.gone(id, labels)
}

// gone is what a terminal that no longer exists means to the layout: a quick terminal is
// drawn closed unless its thread has another; a terminal a reset replaced has its tab follow
// the new one (the removal may arrive before the new shell's first event); any other has its
// tab closed and is forgotten.
//
// Only what the layout held after the last commit the glue acted on (prev) is judged: a tab
// a later commit put back (a reopen, a snooze's restore) names its old, ended terminal until
// the glue acts on that commit and starts its fresh shell. Such a terminal waits (settle).
func (g *layoutGlue) gone(id string, labels map[string]string) {
	if termlabel.IsQuick(labels) {
		g.quickGone(labels[termlabel.Thread])
		return
	}
	if _, ok := g.pending[id]; ok {
		return // a previous daemon's, waiting for its fresh shell (layout_restore.go)
	}
	if !core.Holds(g.state(), id) {
		return
	}
	if g.prev == nil || !core.Holds(g.prev, id) {
		g.waiting[id] = true
		return
	}
	for _, t := range g.opts.Terminals.List(g.ctx) {
		if t.Labels[termlabel.Replaces] == id {
			g.apply(&core.ReplaceTerminal{Old: id, New: t.ID})
			return
		}
	}
	g.apply(&core.DropTerminal{Terminal: id})
}

// quickGone draws thread's quick terminal closed when it is open with no shell, unless the
// commit that opened it is one the glue has not acted on yet (a quick terminal a snooze
// ended, brought back with its thread's tab: its fresh shell is coming): that one waits
// (settle).
func (g *layoutGlue) quickGone(thread string) {
	if _, ok := g.pendingQuick[thread]; ok {
		return // waiting for its fresh shell after a restart (layout_restore.go)
	}
	if !quickOpen(g.state(), thread) || g.hasQuick(thread) {
		return
	}
	if !quickOpen(g.prev, thread) {
		g.waitingQuick[thread] = true
		return
	}
	g.apply(&core.SetQuick{Thread: thread, Open: false})
}

// quickOpen reports whether st draws thread's quick terminal open.
func quickOpen(st *core.State, thread string) bool {
	if st == nil {
		return false
	}
	ts := st.Threads[thread]
	return ts != nil && ts.Quick != nil && ts.Quick.Open
}

// hasQuick reports whether thread has a running quick terminal.
func (g *layoutGlue) hasQuick(thread string) bool {
	for _, t := range g.opts.Terminals.List(g.ctx) {
		if termlabel.IsQuick(t.Labels) && t.Labels[termlabel.Thread] == thread && t.State != terminal.StateExited {
			return true
		}
	}
	return false
}

// commit acts on a layout commit the glue has not covered yet (layoutEvent) and remembers
// the state after it.
func (g *layoutGlue) commit(ev layoutstore.Event) {
	if ev.Rev <= g.prevRev {
		return // a resync covered it
	}
	g.layoutEvent(ev)
	g.prev = ev.State
	if g.prev == nil {
		g.prev = g.state()
	}
	g.settle()
}

// settle judges again what was waiting for the glue to act on a commit (waiting,
// waitingQuick): a terminal still gone and still held has its tab closed, a quick terminal
// still without a shell is drawn closed; one the commit's fresh shell took over is let be.
// What is still ahead of the commits acted on waits again.
func (g *layoutGlue) settle() {
	if len(g.waiting) == 0 && len(g.waitingQuick) == 0 {
		return
	}
	ids, threads := g.waiting, g.waitingQuick
	g.waiting, g.waitingQuick = map[string]bool{}, map[string]bool{}
	for id := range ids {
		if _, err := g.opts.Terminals.Get(g.ctx, id); errors.Is(err, terminal.ErrNotFound) {
			g.gone(id, nil)
		}
	}
	for th := range threads {
		g.quickGone(th)
	}
}

// resync catches up on what a subscription dropped: for layout events, what the commits in
// between did to terminals (catchUp from the state after the last commit acted on to the
// state now); for thread events, every thread as the thread store has it now.
func (g *layoutGlue) resync() {
	threads, layouts := g.threadEvents, g.layoutEvents
	if n := layouts.Dropped(); n != g.layoutDrops {
		g.opts.Log.Warn("layout: the glue missed layout events; catching up from the layout", "dropped", n-g.layoutDrops)
		g.layoutDrops = n
		snap := g.opts.Layout.Snapshot()
		g.catchUp(g.prev, snap.State)
		g.prev, g.prevRev = snap.State, snap.Rev
		g.settle()
	}
	if n := threads.Dropped(); n != g.threadDrops {
		g.opts.Log.Warn("layout: the glue missed thread events; catching up from the threads", "dropped", n-g.threadDrops)
		g.threadDrops = n
		g.resyncThreads()
	}
}

// catchUp does what the layout commits from prev to now meant for terminals, as layoutEvent
// does for one: a terminal prev held and now does not hold ended (unless a reset replaced
// it), a terminal tab restored as a fresh shell (a remembered fresh record in prev, an
// open tab of the same old terminal now) gets its shell, and so does a quick terminal a
// snooze ended that is open again.
func (g *layoutGlue) catchUp(prev, now *core.State) {
	if prev == nil || now == nil {
		return
	}
	held := map[string]bool{}
	for _, id := range core.HeldTerminals(now) {
		held[id] = true
	}
	var replaced map[string]bool
	for _, id := range core.HeldTerminals(prev) {
		if held[id] {
			continue
		}
		if replaced == nil {
			replaced = map[string]bool{}
			for _, t := range g.opts.Terminals.List(g.ctx) {
				if old := t.Labels[termlabel.Replaces]; old != "" {
					replaced[old] = true
				}
			}
		}
		if !replaced[id] {
			g.end(id)
		}
	}
	fresh := map[string]bool{}
	for _, ts := range prev.Threads {
		if ts.Remembered == nil {
			continue
		}
		for _, rt := range ts.Remembered.Tabs {
			if rt.Fresh != nil && rt.Tab != nil && rt.Tab.Kind == "terminal" {
				fresh[rt.Tab.Params[core.TerminalParam]] = true
			}
		}
	}
	for _, sp := range now.Spaces {
		for _, p := range core.Panes(sp.Root) {
			for _, tb := range p.Tabs {
				if tb.Kind == "terminal" && fresh[tb.Params[core.TerminalParam]] {
					g.fresh(tb.ID)
				}
			}
		}
	}
	for th, ts := range prev.Threads {
		if ts.Quick == nil || !ts.Quick.Fresh {
			continue
		}
		if q := now.Threads[th]; q != nil && q.Quick != nil && q.Quick.Open && !q.Quick.Fresh {
			g.freshQuick(th)
		}
	}
}

// resyncThreads places every thread as the thread store has it now, as its events would
// have: a new or unarchived one joins its space, and one that is gone is forgotten.
func (g *layoutGlue) resyncThreads() {
	snap := g.opts.Threads()
	if snap == nil {
		return
	}
	seen := make(map[string]bool, len(snap.Threads))
	for _, t := range snap.Threads {
		seen[t.ID] = true
		g.threadEvent(thread.Updated{Thread: t})
	}
	for id := range g.seen {
		if !seen[id] {
			g.threadEvent(thread.Removed{ID: id})
		}
	}
}

// layoutEvent ends the terminals a commit closed by themselves or ended, and starts the
// fresh shells it restored.
func (g *layoutGlue) layoutEvent(ev layoutstore.Event) {
	if ev.Op == "drop_terminal" {
		return // its terminal is gone already
	}
	var end []string
	for _, tb := range ev.Result.Closed {
		if tb.Kind == "terminal" {
			end = append(end, tb.Params[core.TerminalParam])
		}
	}
	for _, tb := range ev.Result.Ended {
		end = append(end, tb.Params[core.TerminalParam])
	}
	st := g.state()
	for _, id := range end {
		if id != "" && !core.Holds(st, id) {
			g.end(id)
		}
	}
	for _, tab := range ev.Result.Fresh {
		g.fresh(tab)
	}
	if th := ev.Result.FreshQuick; th != "" {
		g.freshQuick(th)
	}
}

// end kills and removes terminal id in the background: a shell or an action run (what
// terminal.remove ends), never a plugin's terminal or an unlabelled one, which their owners
// end.
func (g *layoutGlue) end(id string) {
	t, err := g.opts.Terminals.Get(g.ctx, id)
	if err != nil || !termlabel.IsPanel(t.Labels) {
		return
	}
	g.wg.Go(func() {
		ctx, cancel := context.WithTimeout(g.ctx, reapTimeout)
		defer cancel()
		if err := terminal.KillAndRemove(ctx, g.opts.Terminals, id); err != nil && g.ctx.Err() == nil {
			g.opts.Log.Warn("layout: end the terminal of a closed tab", "terminal", id, "err", err)
		}
	})
}

// fresh starts a new shell for terminal tab id, restored after a snooze or reopened, in its
// thread's checkout (a free terminal's: the home directory), and points the tab at it. A
// thread with no checkout (or gone) gets no shell, and the tab closes.
func (g *layoutGlue) fresh(tabID string) {
	_, _, tb := g.state().FindTab(tabID)
	if tb == nil || tb.Kind != "terminal" {
		return
	}
	old := tb.Params[core.TerminalParam]
	var spec terminal.Spec
	if tb.Thread == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			g.opts.Log.Warn("layout: no home directory for a reopened terminal; its tab closes", "tab", tabID, "err", err)
			g.apply(&core.CloseTab{Tab: tabID})
			return
		}
		spec = terminal.Spec{Argv: g.opts.Shell(), Cwd: home, Labels: termlabel.Free()}
	} else {
		th, ok := g.opts.Threads().Thread(tb.Thread)
		if !ok || th.WorktreePath == "" {
			g.opts.Log.Info("layout: no checkout for a restored terminal; its tab closes", "thread", tb.Thread, "tab", tabID)
			g.apply(&core.CloseTab{Tab: tabID})
			return
		}
		spec = terminal.Spec{Argv: g.opts.Shell(), Cwd: th.WorktreePath, Labels: termlabel.Shell(th.ID, th.ProjectID, th.WorktreePath)}
	}
	t, err := g.opts.Terminals.Create(g.ctx, spec)
	if err != nil {
		g.opts.Log.Warn("layout: start a restored terminal; its tab closes", "thread", tb.Thread, "tab", tabID, "err", err)
		g.apply(&core.CloseTab{Tab: tabID})
		return
	}
	g.labels[t.ID] = t.Labels
	g.apply(&core.ReplaceTerminal{Old: old, New: t.ID})
}

// freshQuick starts a new quick shell for thread, whose quick terminal a snooze ended and
// its tab's opening brought back (core.Quick.Fresh), in the thread's checkout. One already
// running (terminal.quick started it meanwhile) is kept. A thread with no checkout (or gone)
// gets none, and its quick terminal is drawn closed.
func (g *layoutGlue) freshQuick(thread string) {
	if g.hasQuick(thread) {
		return
	}
	th, ok := g.opts.Threads().Thread(thread)
	if !ok || th.WorktreePath == "" {
		g.opts.Log.Info("layout: no checkout for a restored quick terminal; it closes", "thread", thread)
		g.apply(&core.SetQuick{Thread: thread, Open: false})
		return
	}
	t, err := g.opts.Terminals.Create(g.ctx, terminal.Spec{
		Argv: g.opts.Shell(), Cwd: th.WorktreePath, Labels: termlabel.QuickShell(th.ID, th.ProjectID, th.WorktreePath),
	})
	if err != nil {
		g.opts.Log.Warn("layout: start a restored quick terminal; it closes", "thread", thread, "err", err)
		g.apply(&core.SetQuick{Thread: thread, Open: false})
		return
	}
	g.labels[t.ID] = t.Labels
}

// sweep drops what the layout holds of terminals that no longer exist, and draws closed the
// quick terminals that have no shell; what a commit the glue has not acted on yet put back
// waits for it (gone, quickGone).
func (g *layoutGlue) sweep() {
	st := g.state()
	for _, id := range core.HeldTerminals(st) {
		if _, err := g.opts.Terminals.Get(g.ctx, id); errors.Is(err, terminal.ErrNotFound) {
			g.gone(id, nil)
		}
	}
	for th := range st.Threads {
		g.quickGone(th)
	}
}

// layoutShellsGoing is the thread store's ShellsGoing: before an archived or removed
// thread's shells go, the layout closes its tabs and forgets it (archive_thread). A snooze
// removes no shells: the glue closes its tabs on the thread's update (threadEvent).
func layoutShellsGoing(log *slog.Logger, l layoutstore.Store) func(context.Context, string, thread.ShellsGo) {
	return func(ctx context.Context, id string, _ thread.ShellsGo) {
		applyLayout(context.WithoutCancel(ctx), log, l, &core.ArchiveThread{Thread: id})
	}
}
