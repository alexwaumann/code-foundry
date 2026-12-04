package daemon

import (
	"context"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/internal/termsave"
)

// Terminals across a daemon restart (layout_restore.go): each "daemon" is a glue over a layout
// fake, a terminal fake and the same terminal_restore table; a restart stops one, keeps its
// layout and the table, and starts the next over an empty terminal store, as the real daemon
// comes back with no shell running.

// restoreDaemon starts a glue that saves to saves, over st (nil: a new layout).
func restoreDaemon(t *testing.T, threads []thread.Thread, saves shellSaves, st *core.State, prefix string) *glueEnv {
	t.Helper()
	return newGlueEnvWith(t, threads, func(e *glueEnv) {
		e.terms.IDPrefix = prefix
		if st != nil {
			e.layout.Put(st)
		}
	}, func(o *layoutGlueOptions) {
		o.Saves = saves
		o.SaveDelay = 5 * time.Millisecond
	})
}

// restart stops e as a clean stop does (the glue first, its shells still running, then the
// shells) and starts the next daemon over its layout.
func (e *glueEnv) restart(saves shellSaves, prefix string) *glueEnv {
	e.t.Helper()
	e.stop()
	e.mu.Lock()
	threads := slices.Clone(e.thrs)
	e.mu.Unlock()
	return restoreDaemon(e.t, threads, saves, e.state(), prefix)
}

// start runs a shell with labels in cwd.
func (e *glueEnv) start(labels map[string]string, cwd string) string {
	e.t.Helper()
	tm, err := e.terms.Create(e.ctx, terminal.Spec{Argv: []string{"zsh"}, Cwd: cwd, Labels: labels})
	if err != nil {
		e.t.Fatal(err)
	}
	return tm.ID
}

func (e *glueEnv) facts(id, cwd, fg string) {
	e.t.Helper()
	if err := e.terms.SetFacts(id, cwd, fg, ""); err != nil {
		e.t.Fatal(err)
	}
}

// tabTerminal is tab's terminal now ("" when the tab is not open).
func (e *glueEnv) tabTerminal(tab string) string {
	_, _, tb := e.state().FindTab(tab)
	if tb == nil {
		return ""
	}
	return tb.Params[core.TerminalParam]
}

// restoredTab reports whether tab, which showed old, now shows a running shell; spec is how it
// was started.
func (e *glueEnv) restoredTab(tab, old string) (terminal.Spec, bool) {
	id := e.tabTerminal(tab)
	if id == "" || id == old || !e.running(id) {
		return terminal.Spec{}, false
	}
	return e.terms.Spec(id)
}

func (e *glueEnv) quickShell(thread string) (terminal.Spec, bool) {
	for _, tm := range e.terms.List(e.ctx) {
		if termlabel.IsQuick(tm.Labels) && tm.Labels[termlabel.Thread] == thread {
			return e.terms.Spec(tm.ID)
		}
	}
	return terminal.Spec{}, false
}

func savedRows(t *testing.T, saves *termsave.DB) map[string]termsave.Shell {
	t.Helper()
	rows, err := saves.Load(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return rows
}

func checkout(t *testing.T) (wt, src string) {
	t.Helper()
	wt = t.TempDir()
	src = filepath.Join(wt, "src")
	if err := os.Mkdir(src, 0o755); err != nil {
		t.Fatal(err)
	}
	return wt, src
}

// A restart brings back every shell tab open in the current space and the quick terminal of
// the thread shown there, at once, each as a login shell in the folder its old shell was last
// in, with the command that was in its foreground as the "Run again" line and none for a
// shell at its prompt. An action run's tab, and a shell that exited before the restart, do
// not come back. The rows follow the new shells. A crash (no final write) restores the same.
func TestLayoutGlueRestartRestoresShells(t *testing.T) {
	for _, stop := range []string{"clean", "crash"} {
		t.Run(stop, func(t *testing.T) {
			wt, src := checkout(t)
			free := t.TempDir()
			thA := thread.Thread{ID: "th-a", ProjectID: "pj", WorktreePath: wt}
			saves := termsave.New(dbtest.Open(t))
			crashable := &crashableSaves{DB: saves}
			a := restoreDaemon(t, []thread.Thread{thA}, crashable, nil, "a-")
			threadTab := a.apply(&core.OpenThread{Thread: "th-a", Focus: true}).Result.Tab
			x := a.start(termlabel.Shell("th-a", "pj", wt), wt)
			y := a.start(termlabel.Shell("th-a", "pj", wt), wt)
			f := a.start(termlabel.Free(), free)
			run := a.start(termlabel.ActionTerminal("th-a", "pj", wt, "act", "dev", "run-1"), wt)
			gone := a.start(termlabel.Shell("th-a", "pj", wt), wt)
			q := a.start(termlabel.QuickShell("th-a", "pj", wt), wt)
			tx, ty, tf, trun, tgone := a.termTab("th-a", x), a.termTab("th-a", y), a.termTab("", f), a.termTab("th-a", run), a.termTab("th-a", gone)
			a.apply(&core.SetQuick{Thread: "th-a", Open: true})
			a.apply(&core.FocusTab{Tab: threadTab})
			a.facts(x, src, "sleep 600")
			a.facts(y, wt, "")
			a.facts(f, free, "")
			a.facts(q, src, "npm run dev")
			if err := a.terms.Exit(gone, 0); err != nil {
				t.Fatal(err)
			}
			if err := a.terms.Remove(a.ctx, gone); err != nil {
				t.Fatal(err)
			}
			a.eventually("the shells' facts saved", func() bool {
				rows := savedRows(t, saves)
				return rows[x].Cwd == src && rows[x].Foreground == "sleep 600" && rows[y].Cwd == wt &&
					rows[f].Cwd == free && rows[q].Foreground == "npm run dev" && !termlabel.IsQuick(rows[x].Labels) && termlabel.IsQuick(rows[q].Labels)
			})
			a.eventually("the exited shell's tab and row go", func() bool {
				_, saved := savedRows(t, saves)[gone]
				return a.tabTerminal(tgone) == "" && !saved
			})
			if _, ok := savedRows(t, saves)[run]; ok {
				t.Error("an action run was saved")
			}

			if stop == "crash" {
				crashable.crashed.Store(true) // nothing written from here on: no final write
			}
			b := a.restart(saves, "b-")
			var sx, sy, sf, sq terminal.Spec
			b.eventually("the tabs in the current space and the shown quick terminal come back", func() bool {
				var ok [4]bool
				sx, ok[0] = b.restoredTab(tx, x)
				sy, ok[1] = b.restoredTab(ty, y)
				sf, ok[2] = b.restoredTab(tf, f)
				sq, ok[3] = b.quickShell("th-a")
				return ok == [4]bool{true, true, true, true}
			})
			for _, c := range []struct {
				name     string
				spec     terminal.Spec
				cwd      string
				labels   map[string]string
				tab, ran string
			}{
				{"cd'd shell", sx, src, termlabel.Shell("th-a", "pj", wt), tx, "sleep 600"},
				{"shell at its prompt", sy, wt, termlabel.Shell("th-a", "pj", wt), ty, ""},
				{"free shell", sf, free, termlabel.Free(), tf, ""},
				{"quick shell", sq, src, termlabel.QuickShell("th-a", "pj", wt), "", ""},
			} {
				if c.spec.Cwd != c.cwd || !slices.Equal(c.spec.Argv, []string{"zsh"}) || !maps.Equal(c.spec.Labels, c.labels) {
					t.Errorf("%s: started %+v, want zsh in %s labelled %v", c.name, c.spec, c.cwd, c.labels)
				}
				if c.tab == "" {
					continue
				}
				_, _, tb := b.state().FindTab(c.tab)
				if ran, has := tb.Params[core.RanParam]; ran != c.ran || has != (c.ran != "") {
					t.Errorf("%s: ran %q (%v), want %q", c.name, ran, has, c.ran)
				}
			}
			b.eventually("the quick terminal's Run again line", func() bool {
				ts := b.state().Threads["th-a"]
				return ts != nil && ts.Quick != nil && ts.Quick.Open && ts.Quick.Ran == "npm run dev"
			})
			b.eventually("the action run's tab closes", func() bool { return b.tabTerminal(trun) == "" })
			b.eventually("the rows name the new shells only", func() bool {
				rows := savedRows(t, saves)
				want := []string{b.tabTerminal(tx), b.tabTerminal(ty), b.tabTerminal(tf)}
				for _, tm := range b.terms.List(b.ctx) {
					if termlabel.IsQuick(tm.Labels) {
						want = append(want, tm.ID)
					}
				}
				return len(rows) == len(want) && !slices.ContainsFunc(want, func(id string) bool { _, ok := rows[id]; return !ok })
			})
			if n := len(b.terms.List(b.ctx)); n != 4 {
				t.Errorf("%d shells started, want 4", n)
			}
		})
	}
}

// crashableSaves stands in for a daemon killed with SIGKILL: once crashed, nothing more is
// written (no final write at stop).
type crashableSaves struct {
	*termsave.DB
	crashed atomic.Bool
}

func (c *crashableSaves) Write(ctx context.Context, put []termsave.Shell, del []string) error {
	if c.crashed.Load() {
		return nil
	}
	return c.DB.Write(ctx, put, del)
}

// Only what is on screen starts at once. A tab in another space starts when that space is
// shown and it is its pane's front tab; a background tab when it is brought to the front; a
// quick terminal when its thread's tab is shown; a closed thread's remembered terminal tab
// when the thread opens and it is shown; a snoozed thread's when it wakes. Until then its row
// is kept, so a second restart still restores it.
func TestLayoutGlueRestoreWaitsUntilShown(t *testing.T) {
	wt, src := checkout(t)
	threads := []thread.Thread{
		{ID: "th-a", ProjectID: "pj", WorktreePath: wt}, {ID: "th-b", ProjectID: "pj", WorktreePath: wt},
		{ID: "th-c", ProjectID: "pj", WorktreePath: wt}, {ID: "th-d", ProjectID: "pj", WorktreePath: wt},
	}
	saves := termsave.New(dbtest.Open(t))
	a := restoreDaemon(t, slices.Clone(threads), saves, nil, "a-")
	main := a.state().CurrentSpace
	shell := func(th string) string { return a.start(termlabel.Shell(th, "pj", wt), wt) }

	// Main: th-a with a terminal tab. Other: th-b with two terminal tabs and its quick terminal.
	a.apply(&core.OpenThread{Thread: "th-a", Focus: true})
	m := shell("th-a")
	tm := a.termTab("th-a", m)
	other := a.apply(&core.NewSpace{Name: "Other", Switch: true}).Result.Space
	a.apply(&core.MoveThreadToSpace{Thread: "th-b", Space: other})
	bTab := a.apply(&core.OpenThread{Thread: "th-b", Focus: true}).Result.Tab
	o1, o2 := shell("th-b"), shell("th-b")
	to1, to2 := a.termTab("th-b", o1), a.termTab("th-b", o2)
	qb := a.start(termlabel.QuickShell("th-b", "pj", wt), wt)
	a.apply(&core.SetQuick{Thread: "th-b", Open: true})
	a.apply(&core.FocusTab{Tab: bTab})
	a.apply(&core.SwitchSpace{Space: main})
	// th-c closed with a terminal tab; th-d snoozed with one.
	a.apply(&core.OpenThread{Thread: "th-c", Focus: true})
	c := shell("th-c")
	tc := a.termTab("th-c", c)
	a.apply(&core.CloseThread{Thread: "th-c"})
	a.apply(&core.OpenThread{Thread: "th-d", Focus: true})
	d := shell("th-d")
	td := a.termTab("th-d", d)
	snoozed := threads[3]
	snoozed.SnoozedUntil = time.Unix(4e9, 0)
	a.publish(thread.Updated{Thread: snoozed})
	a.eventually("th-d snoozed", func() bool { ts := a.state().Threads["th-d"]; return ts != nil && ts.Snoozed })
	for _, id := range []string{m, o1, o2, c, d, qb} {
		a.facts(id, src, "")
	}
	a.facts(o2, src, "make watch")
	a.eventually("every shell saved", func() bool {
		rows := savedRows(t, saves)
		return !slices.ContainsFunc([]string{m, o1, o2, c, d, qb}, func(id string) bool { return rows[id].Cwd != src })
	})
	waiting := []string{o1, o2, c, d, qb}

	// The first restart: only Main's tab.
	b := a.restart(saves, "b-")
	b.eventually("Main's tab comes back", func() bool { _, ok := b.restoredTab(tm, m); return ok })
	settle()
	if n := len(b.terms.List(b.ctx)); n != 1 {
		for _, x := range b.terms.List(b.ctx) {
			t.Logf("%s %v", x.ID, x.Labels)
		}
		out, _ := core.Encode(b.state())
		t.Logf("%s", out)
		t.Fatalf("%d shells started, want only Main's", n)
	}
	// A second restart before any was shown: they still wait, their rows kept.
	cc := b.restart(saves, "c-")
	cc.eventually("Main's tab comes back again", func() bool { _, ok := cc.restoredTab(tm, b.tabTerminal(tm)); return ok })
	settle()
	rows := savedRows(t, saves)
	for _, id := range waiting {
		if _, ok := rows[id]; !ok {
			t.Errorf("the row of %s, still waiting, is gone", id)
		}
	}
	if n := len(cc.terms.List(cc.ctx)); n != 1 {
		t.Fatalf("%d shells started after the second restart, want 1", n)
	}

	// Other shown: its front tabs and th-b's quick terminal (th-b's tab is in front).
	cc.apply(&core.SwitchSpace{Space: other})
	cc.eventually("th-b's quick terminal starts", func() bool { _, ok := cc.quickShell("th-b"); return ok })
	front := func(tab string) bool {
		_, p, _ := cc.state().FindTab(tab)
		return p != nil && p.Active == tab
	}
	fronts := map[string]bool{to1: front(to1), to2: front(to2)}
	for tab, old := range map[string]string{to1: o1, to2: o2} {
		if fronts[tab] {
			cc.eventually("a front tab of Other starts", func() bool { _, ok := cc.restoredTab(tab, old); return ok })
			continue
		}
		settle()
		if _, ok := cc.restoredTab(tab, old); ok {
			t.Errorf("tab %s started behind another", tab)
		}
		cc.apply(&core.FocusTab{Tab: tab})
		cc.eventually("a background tab starts when brought to the front", func() bool { _, ok := cc.restoredTab(tab, old); return ok })
	}
	_, _, tb := cc.state().FindTab(to2)
	if tb.Params[core.RanParam] != "make watch" {
		t.Errorf("ran %q, want make watch", tb.Params[core.RanParam])
	}

	// th-c opened, its terminal tab brought to the front.
	cc.apply(&core.SwitchSpace{Space: main})
	settle()
	if _, ok := cc.restoredTab(tc, c); ok {
		t.Error("a closed thread's terminal started")
	}
	cc.apply(&core.OpenThread{Thread: "th-c", Focus: true})
	cc.apply(&core.FocusTab{Tab: tc})
	cc.eventually("th-c's terminal starts once shown", func() bool { _, ok := cc.restoredTab(tc, c); return ok })

	// th-d wakes: its tab and set come back.
	if _, ok := cc.restoredTab(td, d); ok {
		t.Error("a snoozed thread's terminal started")
	}
	cc.publish(thread.Updated{Thread: thread.Thread{ID: "th-d", ProjectID: "pj", WorktreePath: wt}})
	cc.woken("th-d")
	cc.eventually("th-d's terminal tab is back", func() bool { return cc.tabTerminal(td) != "" })
	cc.apply(&core.FocusTab{Tab: td})
	cc.eventually("th-d's terminal starts once shown", func() bool { _, ok := cc.restoredTab(td, d); return ok })
	if spec, _ := cc.restoredTab(td, d); spec.Cwd != src {
		t.Errorf("th-d's shell in %q, want %s", spec.Cwd, src)
	}
	cc.eventually("no row of an old shell is left", func() bool {
		rows := savedRows(t, saves)
		return !slices.ContainsFunc(append(waiting, m), func(id string) bool { _, ok := rows[id]; return ok })
	})
}

// A tab whose waiting shell's thread was archived meanwhile, or that the user closed before it
// was shown, stops waiting: nothing starts and its row goes.
func TestLayoutGlueRestoreForgetsWhatWentAway(t *testing.T) {
	wt, _ := checkout(t)
	threads := []thread.Thread{{ID: "th-a", ProjectID: "pj", WorktreePath: wt}, {ID: "th-b", ProjectID: "pj", WorktreePath: wt}}
	saves := termsave.New(dbtest.Open(t))
	a := restoreDaemon(t, threads, saves, nil, "a-")
	main := a.state().CurrentSpace
	other := a.apply(&core.NewSpace{Name: "Other", Switch: true}).Result.Space
	a.apply(&core.MoveThreadToSpace{Thread: "th-a", Space: other})
	a.apply(&core.OpenThread{Thread: "th-a", Focus: true})
	x := a.start(termlabel.Shell("th-a", "pj", wt), wt)
	y := a.start(termlabel.Free(), wt)
	a.termTab("th-a", x)
	ty := a.termTab("", y)
	a.apply(&core.SwitchSpace{Space: main})
	a.eventually("saved", func() bool { rows := savedRows(t, saves); _, ok1 := rows[x]; _, ok2 := rows[y]; return ok1 && ok2 })

	b := a.restart(saves, "b-")
	b.goings(b.ctx, "th-a", thread.ShellsArchived)
	b.apply(&core.CloseTab{Tab: ty})
	b.eventually("the rows go", func() bool { return len(savedRows(t, saves)) == 0 })
	b.apply(&core.SwitchSpace{Space: other})
	settle()
	if n := len(b.terms.List(b.ctx)); n != 0 {
		t.Errorf("%d shells started", n)
	}
}

// Where a restored shell starts, by its thread (or its saved labels when it has none) and its
// saved folder; none where the reaper would end it.
func TestRestoreSpec(t *testing.T) {
	wt, src := checkout(t)
	goneDir := filepath.Join(wt, "gone")
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	g := &layoutGlue{opts: layoutGlueOptions{
		Shell: func() []string { return []string{"zsh", "-l"} },
		Threads: func() *thread.Snapshot {
			return &thread.Snapshot{Threads: []thread.Thread{
				{ID: "th-a", ProjectID: "pj", WorktreePath: wt},
				{ID: "th-nocheckout", ProjectID: "pj"},
				{ID: "th-gonecheckout", ProjectID: "pj", WorktreePath: goneDir},
				{ID: "th-removing", ProjectID: "pj", WorktreePath: wt, Removing: true},
			}}
		},
	}}
	wtShell := map[string]string{termlabel.Kind: termlabel.KindShell, termlabel.Project: "pj", termlabel.Worktree: wt}
	for _, tc := range []struct {
		name   string
		thread string
		saved  termsave.Shell
		quick  bool
		ok     bool
		cwd    string
		labels map[string]string
	}{
		{name: "thread, its folder", thread: "th-a", saved: termsave.Shell{Cwd: src}, ok: true, cwd: src, labels: termlabel.Shell("th-a", "pj", wt)},
		{name: "thread, folder gone: the checkout", thread: "th-a", saved: termsave.Shell{Cwd: goneDir}, ok: true, cwd: wt, labels: termlabel.Shell("th-a", "pj", wt)},
		{name: "thread, no folder saved", thread: "th-a", ok: true, cwd: wt, labels: termlabel.Shell("th-a", "pj", wt)},
		{name: "quick", thread: "th-a", saved: termsave.Shell{Cwd: src}, quick: true, ok: true, cwd: src, labels: termlabel.QuickShell("th-a", "pj", wt)},
		{name: "thread gone", thread: "th-x", saved: termsave.Shell{Cwd: src}},
		{name: "thread being removed", thread: "th-removing", saved: termsave.Shell{Cwd: src}},
		{name: "thread without a checkout", thread: "th-nocheckout", saved: termsave.Shell{Cwd: src}},
		{name: "checkout gone from disk", thread: "th-gonecheckout", saved: termsave.Shell{Cwd: src}},
		{name: "free, its folder", saved: termsave.Shell{Labels: termlabel.Free(), Cwd: src}, ok: true, cwd: src, labels: termlabel.Free()},
		{name: "free, folder gone: home", saved: termsave.Shell{Labels: termlabel.Free(), Cwd: goneDir}, ok: true, cwd: home, labels: termlabel.Free()},
		{name: "worktree shell, folder gone: the worktree", saved: termsave.Shell{Labels: wtShell, Cwd: goneDir}, ok: true, cwd: wt, labels: wtShell},
		{name: "worktree shell, worktree gone", saved: termsave.Shell{Labels: map[string]string{termlabel.Kind: termlabel.KindShell, termlabel.Worktree: goneDir}, Cwd: src}},
		{name: "a reset's label is dropped", saved: termsave.Shell{Labels: map[string]string{termlabel.Kind: termlabel.KindShell, termlabel.Replaces: "t-old"}, Cwd: src}, ok: true, cwd: src, labels: termlabel.Free()},
		{name: "not a shell", saved: termsave.Shell{Labels: termlabel.ActionTerminal("", "pj", wt, "a", "dev", "r"), Cwd: src}},
		{name: "quick with no thread", saved: termsave.Shell{Labels: termlabel.Free(), Cwd: src}, quick: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spec, ok := g.restoreSpec(tc.thread, tc.saved, tc.quick)
			if ok != tc.ok {
				t.Fatalf("ok %v, want %v", ok, tc.ok)
			}
			if !ok {
				return
			}
			if spec.Cwd != tc.cwd || !maps.Equal(spec.Labels, tc.labels) || !slices.Equal(spec.Argv, []string{"zsh", "-l"}) {
				t.Errorf("got %+v, want zsh -l in %s labelled %v", spec, tc.cwd, tc.labels)
			}
		})
	}
}
