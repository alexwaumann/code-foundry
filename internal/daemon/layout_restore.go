package daemon

import (
	"cmp"
	"context"
	"maps"
	"os"
	"time"

	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/internal/termsave"
)

// Terminals across a daemon restart (docs/notes/terminal-restore.md). No terminal survives
// the daemon, so the glue keeps, for every shell the layout holds (an open tab, a remembered
// tab of a closed or snoozed thread) and every quick shell, the folder it was last in and the
// command in its foreground (termsave, written saveDelay after they change, so a crash is
// covered too). At start, a held terminal that is gone and has such a row is not dropped by the
// sweep: its tab stays, waiting (pending), and gets a fresh login shell in that folder, or in
// its thread's checkout (a free shell's: the home directory) when the folder is gone. An open
// quick terminal whose shell is gone waits the same way (pendingQuick).
//
// When a waiting shell starts: at start, every waiting tab open in the current space and the
// quick terminal of a thread shown there; after that, a tab when it is shown (the active tab
// of a pane of the current space) and a quick terminal when its thread is. A restart with
// many threads starts only what is on screen. The command that was in the foreground becomes
// the tab's (or quick terminal's) "Run again" line; nothing runs by itself.
//
// An action run, a plugin's terminal and an unlabelled one have no row, so their tabs close as
// before; a terminal closed or exited is removed, and its row with it. The thread and worktree
// rules of the reaper (shells.go) hold: a thread gone or without a checkout on disk, or a
// worktree shell whose worktree is gone, gets no shell, and its tab closes.

// saveDelay is how long after a shell's facts change the glue writes them.
const saveDelay = time.Second

// shellSaves is where the glue keeps its shells' facts: *termsave.DB.
type shellSaves interface {
	Load(ctx context.Context) (map[string]termsave.Shell, error)
	Write(ctx context.Context, put []termsave.Shell, del []string) error
}

// loadSaved reads the rows a previous daemon wrote and marks which held terminals and open
// quick terminals wait for a fresh shell.
func (g *layoutGlue) loadSaved() {
	if g.opts.Saves == nil {
		return
	}
	g.written = map[string]termsave.Shell{}
	rows, err := g.opts.Saves.Load(g.ctx)
	if err != nil {
		g.opts.Log.Warn("layout: read the saved terminals; none comes back", "err", err)
		return
	}
	g.written = rows
	st := g.state()
	live := map[string]bool{}
	for _, t := range g.opts.Terminals.List(g.ctx) {
		live[t.ID] = true
	}
	for id, s := range rows {
		switch {
		case live[id]:
		case termlabel.IsQuick(s.Labels):
			th := s.Labels[termlabel.Thread]
			if th == "" || !quickOpen(st, th) || g.hasQuick(th) {
				continue
			}
			if cur, ok := g.pendingQuick[th]; !ok || s.At.After(cur.At) {
				g.pendingQuick[th] = s
			}
		case termlabel.IsShell(s.Labels) && core.Holds(st, id):
			g.pending[id] = s
		}
	}
	if n := len(g.pending) + len(g.pendingQuick); n > 0 {
		g.opts.Log.Info("layout: terminals to restore after a restart", "tabs", len(g.pending), "quick", len(g.pendingQuick))
	}
}

// restoreShown starts the waiting shells that are on screen: at start, every waiting tab open
// in the current space; then (and at start too) a waiting tab that is the active tab of an
// expanded pane of the current space, and the quick terminal of a thread whose tab is. What
// the layout no longer holds stops waiting.
func (g *layoutGlue) restoreShown(atStart bool) {
	if len(g.pending) == 0 && len(g.pendingQuick) == 0 {
		return
	}
	st := g.state()
	for id := range g.pending {
		if !core.Holds(st, id) {
			delete(g.pending, id)
			g.markDirty()
		}
	}
	for th := range g.pendingQuick {
		if !quickOpen(st, th) {
			delete(g.pendingQuick, th)
			g.markDirty()
		}
	}
	sp := st.Space(st.CurrentSpace)
	if sp == nil {
		return
	}
	type tabShell struct{ tab, old string }
	var tabs []tabShell
	var quick []string
	for _, p := range core.Panes(sp.Root) {
		for _, tb := range p.Tabs {
			shown := !p.Collapsed && tb.ID == p.Active
			switch tb.Kind {
			case "terminal":
				old := tb.Params[core.TerminalParam]
				if _, ok := g.pending[old]; ok && (atStart || shown) {
					tabs = append(tabs, tabShell{tb.ID, old})
				}
			case "thread":
				if _, ok := g.pendingQuick[tb.Thread]; ok && shown {
					quick = append(quick, tb.Thread)
				}
			}
		}
	}
	for _, x := range tabs {
		g.restoreTab(x.tab, x.old)
	}
	for _, th := range quick {
		g.restoreQuick(th)
	}
}

// restoreTab starts the fresh shell of tab, which showed terminal old before the restart, and
// points the tab at it with the old shell's foreground command as its "Run again" line. With
// nowhere to start it, the tab closes.
func (g *layoutGlue) restoreTab(tab, old string) {
	s := g.pending[old]
	delete(g.pending, old)
	g.markDirty()
	_, _, tb := g.state().FindTab(tab)
	if tb == nil || tb.Params[core.TerminalParam] != old {
		return
	}
	spec, ok := g.restoreSpec(cmp.Or(tb.Thread, s.Labels[termlabel.Thread]), s, false)
	if !ok {
		g.opts.Log.Info("layout: nowhere to restore a terminal; its tab closes", "thread", tb.Thread, "tab", tab)
		g.apply(&core.CloseTab{Tab: tab})
		return
	}
	t, err := g.opts.Terminals.Create(g.ctx, spec)
	if err != nil {
		g.opts.Log.Warn("layout: restore a terminal; its tab closes", "thread", tb.Thread, "tab", tab, "err", err)
		g.apply(&core.CloseTab{Tab: tab})
		return
	}
	g.labels[t.ID] = t.Labels
	g.opts.Log.Info("layout: restored a terminal after a restart", "tab", tab, "old", old, "terminal", t.ID, "cwd", spec.Cwd, "ran", s.Foreground)
	g.apply(&core.ReplaceTerminal{Old: old, New: t.ID, Ran: s.Foreground})
}

// restoreQuick starts thread's fresh quick shell, with the old one's foreground command as its
// "Run again" line. With nowhere to start it, the quick terminal is drawn closed.
func (g *layoutGlue) restoreQuick(thread string) {
	s := g.pendingQuick[thread]
	delete(g.pendingQuick, thread)
	g.markDirty()
	if !quickOpen(g.state(), thread) || g.hasQuick(thread) {
		return
	}
	spec, ok := g.restoreSpec(thread, s, true)
	if !ok {
		g.opts.Log.Info("layout: nowhere to restore a quick terminal; it closes", "thread", thread)
		g.apply(&core.SetQuick{Thread: thread, Open: false})
		return
	}
	t, err := g.opts.Terminals.Create(g.ctx, spec)
	if err != nil {
		g.opts.Log.Warn("layout: restore a quick terminal; it closes", "thread", thread, "err", err)
		g.apply(&core.SetQuick{Thread: thread, Open: false})
		return
	}
	g.labels[t.ID] = t.Labels
	g.opts.Log.Info("layout: restored a quick terminal after a restart", "thread", thread, "terminal", t.ID, "cwd", spec.Cwd, "ran", s.Foreground)
	if s.Foreground != "" {
		g.apply(&core.SetQuick{Thread: thread, Open: true, Ran: s.Foreground})
	}
}

// restoreSpec is the fresh shell for saved shell s: the login shell, as fresh starts one, in
// s's folder when it is still there. A thread's: in the thread's checkout otherwise, labelled
// as the thread's shell (or quick shell) now; none when the thread is gone or its checkout is
// not on disk. A thread-less one: with its saved labels, in its worktree (none when that is
// gone) or, for a free shell, the home directory.
func (g *layoutGlue) restoreSpec(thread string, s termsave.Shell, quick bool) (terminal.Spec, bool) {
	spec := terminal.Spec{Argv: g.opts.Shell()}
	if thread != "" {
		snap := g.opts.Threads()
		if snap == nil {
			return spec, false
		}
		th, ok := snap.Thread(thread)
		if !ok || th.Removing || th.WorktreePath == "" || !isDir(th.WorktreePath) {
			return spec, false
		}
		spec.Labels = termlabel.Shell(th.ID, th.ProjectID, th.WorktreePath)
		if quick {
			spec.Labels = termlabel.QuickShell(th.ID, th.ProjectID, th.WorktreePath)
		}
		spec.Cwd = restoreCwd(s.Cwd, th.WorktreePath)
		return spec, true
	}
	if quick || !termlabel.IsShell(s.Labels) {
		return spec, false
	}
	spec.Labels = maps.Clone(s.Labels)
	delete(spec.Labels, termlabel.Replaces)
	fallback := s.Labels[termlabel.Worktree]
	if fallback != "" && !isDir(fallback) {
		return spec, false // the reaper's rule: its worktree is gone
	}
	if fallback == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return spec, false
		}
		fallback = home
	}
	spec.Cwd = restoreCwd(s.Cwd, fallback)
	return spec, true
}

// restoreCwd is saved when it is a folder still, else fallback.
func restoreCwd(saved, fallback string) string {
	if saved != "" && isDir(saved) {
		return saved
	}
	return fallback
}

func isDir(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.IsDir()
}

// markDirty has the shells' facts written saveDelay from now, unless a write is due already.
func (g *layoutGlue) markDirty() {
	if g.opts.Saves == nil || g.saveC != nil {
		return
	}
	if g.saveTimer == nil {
		g.saveTimer = time.NewTimer(g.opts.SaveDelay)
	} else {
		g.saveTimer.Reset(g.opts.SaveDelay)
	}
	g.saveC = g.saveTimer.C
}

// wanted is every row the table should hold now: each running shell the layout holds and
// each quick shell, with its folder and foreground command, and the rows of what still waits
// for its fresh shell.
func (g *layoutGlue) wanted(ctx context.Context) map[string]termsave.Shell {
	want := map[string]termsave.Shell{}
	for id, s := range g.pending {
		want[id] = s
	}
	for _, s := range g.pendingQuick {
		want[s.Terminal] = s
	}
	st := g.state()
	for _, t := range g.opts.Terminals.List(ctx) {
		if t.State != terminal.StateRunning || !termlabel.IsShell(t.Labels) {
			continue
		}
		if !termlabel.IsQuick(t.Labels) && !core.Holds(st, t.ID) {
			continue
		}
		want[t.ID] = termsave.Shell{Terminal: t.ID, Labels: t.Labels, Cwd: cmp.Or(t.LiveCwd, t.Cwd), Foreground: t.Foreground}
	}
	return want
}

// save writes what changed since the last write: rows of shells that started or whose facts
// changed, and deletes the rows nothing would restore any more.
func (g *layoutGlue) save(ctx context.Context) {
	if g.opts.Saves == nil {
		return
	}
	if g.saveTimer != nil {
		g.saveTimer.Stop()
	}
	g.saveC = nil
	want := g.wanted(ctx)
	now := time.Now()
	var put []termsave.Shell
	var del []string
	for id, s := range want {
		if w, ok := g.written[id]; !ok || !w.Same(s) {
			s.At = now
			put = append(put, s)
		}
	}
	for id := range g.written {
		if _, ok := want[id]; !ok {
			del = append(del, id)
		}
	}
	if len(put) == 0 && len(del) == 0 {
		return
	}
	if err := g.opts.Saves.Write(ctx, put, del); err != nil {
		if ctx.Err() == nil {
			g.opts.Log.Warn("layout: save the terminals' folders", "err", err)
		}
		return
	}
	for _, s := range put {
		g.written[s.Terminal] = s
	}
	for _, id := range del {
		delete(g.written, id)
	}
}
