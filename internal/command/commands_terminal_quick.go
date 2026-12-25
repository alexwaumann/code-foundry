package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"reflect"
	"sync"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// Terminals in the shell window's layout: the tab a new shell gets, the thread's quick
// terminal (cmd+j) and the ring of its terminal tabs (cmd+shift+j).

// openTerminalTab gives new terminal id a tab: linked to thread and placed by the rules, or,
// for a shell of no thread, unlinked in the focused pane of the current space. focus takes the
// user there (wantsFocus). Without a layout it does nothing.
// It returns a phrase for the command's message. pane (a pane's "+" menu) puts
// the tab in that pane instead. terminal.new and action.run's terminal runs use it.
func openTerminalTab(ctx context.Context, store layoutstore.Store, uctx Context, thread, id, pane string, focus bool) (string, error) {
	if store == nil {
		return "", nil
	}
	tb := &core.Tab{Kind: "terminal", Thread: thread, Params: map[string]string{core.TerminalParam: id}}
	c, err := layout{store: store}.apply(ctx, &core.OpenSurface{Pane: pane, Tab: tb, Focus: focus, User: focus, By: uctx.AskingThread()}, !focus)
	if err != nil {
		return "", fmt.Errorf("created terminal %s, but could not open its tab: %w", id, err)
	}
	if c.Result.Pane == "" {
		return fmt.Sprintf("; tab %s beside thread %s", c.Result.Tab, thread), nil
	}
	return fmt.Sprintf("; tab %s in pane %s", c.Result.Tab, c.Result.Pane), nil
}

// OpenThreadTerminal gives terminal id a tab beside thread, without taking the user there: a
// command that the thread asked for and they allowed. It appears once the thread is on screen.
func OpenThreadTerminal(ctx context.Context, store layoutstore.Store, thread, id string) error {
	_, err := openTerminalTab(ctx, store, Context{ActiveThreadID: thread, CallerThreadID: thread}.ByAgent(thread), thread, id, "", false)
	return err
}

// QuickResult is terminal.quick's JSON.
type QuickResult struct {
	// Revision is the layout commit's (the window waits for it before it moves the keyboard).
	Revision   int64  `json:"revision" doc:"The layout's revision once the change is in it."`
	ThreadID   string `json:"threadId"`
	Open       bool   `json:"open" doc:"Whether the thread's quick terminal is open now."`
	TerminalID string `json:"terminalId,omitempty" doc:"The quick terminal, when it is open."`
}

// terminalPaneArg is terminal.new's --pane: the pane's "+" menu.
var terminalPaneArg = paneIDArg("pane", "Open the terminal's tab in this pane (the pane's + menu) instead of placing it")

func terminalLayoutCommands(d TerminalDeps, quick *sync.Mutex) []Command {
	l := layout{store: d.Layout}
	// The terminal's id would be id: this is the thread whose terminal it is.
	threadArg := layoutThreadArg(false)
	threadArg.Name = "thread"
	return []Command{
		{
			Internal:    ForWindow,
			Name:        "terminal.detach-companion",
			JSON:        layoutJSON,
			Title:       "Detach Terminal from Plugin",
			Description: "Forget a terminal tab's plugin task link and keep the shell running. Its thread link and close setting stay unchanged.",
			Category:    "Terminal", NoPalette: true, NoKeybinding: true,
			Args: []ArgSpec{positional(tabIDArg("The terminal tab (default: focused tab)"))},
			When: func(c Context) bool { return c.FromUser() },
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if !uctx.FromUser() {
					return Result{}, fmt.Errorf("only the user can detach another plugin's terminal")
				}
				snap, err := l.state()
				if err != nil {
					return Result{}, err
				}
				_, _, tb, err := l.tab(snap.State, uctx, a, "tab")
				if err != nil {
					return Result{}, err
				}
				link := tb.Params[core.CompanionParam]
				if tb.Kind != "terminal" || link == "" {
					return Result{}, InvalidArg("tab", "this tab has no plugin link")
				}
				c, err := l.apply(ctx, &core.SetTabParams{DetachCompanion: link}, false)
				if err != nil {
					return Result{}, err
				}
				return layoutResult(uctx, c, "detached terminal from "+tb.Params[core.CompanionPluginParam]), nil
			},
		},
		{
			Name:  "terminal.quick",
			JSON:  reflect.TypeFor[QuickResult](),
			Title: "Toggle Quick Terminal",
			Description: "Open or close a thread's quick terminal, the shell drawn under its conversation in its pane. " +
				"Opening starts it when the thread has none running (one per thread) and, from the app, goes to the thread; " +
				"closing only hides it: the shell keeps running. Default: the thread of the focused tab (a thread or a surface linked to one). " +
				"With --run, the command line is typed into it while its shell is at its prompt; when a command still runs in it " +
				"(or that cannot be read), a new terminal of the thread runs it instead, and that one is returned.",
			Category: "Terminal",
			Args: []ArgSpec{
				threadArg,
				{Name: "open", Type: Bool, Description: "Open it (true) or close it (false); default: the opposite of now, and open with --run"},
				{Name: "run", Type: String, Description: "A command line typed into it once it is at its prompt, then Return (busy: a new terminal of the thread runs it)"},
				{Name: "height", Type: Int, Internal: ForWindow, Description: "Its height in layout px; alone, it sets the height and keeps it open or closed"},
				focusArg,
			},
			Keybindings: []string{"cmd+j"},
			NoIndex:     true,
			Asks:        quickRunAsk(d),
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if a.String("run") != "" {
					return quickRun(ctx, d, quick, uctx, a)
				}
				snap, err := l.state()
				if err != nil {
					return Result{}, err
				}
				thread := a.String("thread")
				if thread == "" {
					if err := implicit(uctx, "thread", "thread"); err != nil {
						return Result{}, err
					}
					_, p, err := focused(snap.State, uctx, "thread", "thread")
					if err != nil || p.ActiveTab() == nil || p.ActiveTab().Thread == "" {
						return Result{}, InvalidArg("thread", "the focused tab belongs to no thread: name one")
					}
					thread = p.ActiveTab().Thread
				} else if thread, _, err = l.threadIn(ctx, uctx, a, "thread"); err != nil {
					return Result{}, err
				}
				open := false
				if ts := snap.State.Threads[thread]; ts != nil && ts.Quick != nil {
					open = ts.Quick.Open
				}
				want := !open
				height := a.Int("height")
				if height < 0 {
					return Result{}, InvalidArg("height", "a height below zero")
				}
				switch {
				case a.Has("open"):
					want = a.Bool("open")
				case a.Has("height"):
					// A height drag: the open state stays as it is.
					c, err := l.apply(ctx, &core.SetQuick{Thread: thread, Open: open, Height: float64(height)}, !uctx.FromUser())
					if err != nil {
						return Result{}, err
					}
					out := layoutResult(uctx, c, fmt.Sprintf("thread %s's quick terminal is %d px high", thread, height))
					out.JSON = QuickResult{Revision: int64(c.Rev), ThreadID: thread, Open: open}
					return out, nil
				}
				focus := wantsFocus(uctx, a)
				res := QuickResult{ThreadID: thread, Open: want}
				msg := "closed thread " + thread + "'s quick terminal"
				if want {
					t, created, err := ensureQuick(ctx, d, quick, uctx, thread)
					if err != nil {
						return Result{}, err
					}
					res.TerminalID = t.GetId()
					msg = "opened thread " + thread + "'s quick terminal " + t.GetId()
					if created {
						msg += " (started)"
					}
					if focus {
						if _, err := l.apply(ctx, &core.OpenThread{Thread: thread, Focus: true}, false); err != nil {
							return Result{}, err
						}
					}
				}
				c, err := l.apply(ctx, &core.SetQuick{Thread: thread, Open: want, Height: float64(height)}, !focus)
				if err != nil {
					return Result{}, err
				}
				out := layoutResult(uctx, c, msg)
				res.Revision = int64(c.Rev)
				out.JSON = res
				return out, nil
			},
		},
		{
			Name:     "terminal.cycle",
			Internal: ForWindow,
			JSON:     layoutJSON,
			Title:    "Cycle Thread Terminals",
			Description: "Focus the next step of a thread's ring: its tab, then each of its terminal tabs in layout order, " +
				"then its tab again. From another surface of the thread it goes to the first terminal. Acts on the focused tab " +
				"(--tab: that one); it only moves the user's focus.",
			Category:    "Terminal",
			Args:        []ArgSpec{tabIDArg("The tab to step from (default: the focused tab)"), focusArg},
			Keybindings: []string{"cmd+shift+j"},
			NoIndex:     true,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if err := onlyFocus(uctx, a, "terminal.cycle"); err != nil {
					return Result{}, err
				}
				snap, err := l.state()
				if err != nil {
					return Result{}, err
				}
				_, _, tb, err := l.tab(snap.State, uctx, a, "tab")
				if err != nil {
					return Result{}, err
				}
				step, err := core.NextInRing(snap.State, tb.ID)
				if err != nil {
					return Result{}, layoutErr(err)
				}
				var op core.Op = &core.FocusTab{Tab: step.Tab}
				msg := "focused tab " + step.Tab
				switch step.Tab {
				case "":
					op, msg = &core.OpenThread{Thread: step.Thread, Focus: true}, "opened thread "+step.Thread
				case tb.ID:
					msg = "thread " + step.Thread + " has no terminal tab to cycle to"
				}
				c, err := l.apply(ctx, op, false)
				if err != nil {
					return Result{}, err
				}
				return layoutResult(uctx, c, msg), nil
			},
		},
	}
}

// quickRun is terminal.quick --run: the line typed into the thread's quick terminal, started
// when it has none, while its shell is at its prompt; a busy one is never typed into, and a new
// terminal of the thread runs the line instead. The quick terminal is not opened or closed.
func quickRun(ctx context.Context, d TerminalDeps, quick *sync.Mutex, uctx Context, a Args) (Result, error) {
	if a.Has("open") && !a.Bool("open") {
		return Result{}, InvalidArg("open", "--run types into the quick terminal, so it does not close it")
	}
	run, err := runInput(a.String("run"))
	if err != nil {
		return Result{}, err
	}
	thread := cmp.Or(a.String("thread"), uctx.ActiveThreadID)
	if thread == "" {
		return Result{}, InvalidArg("thread", "the quick terminal belongs to a thread: run it with a thread (--thread)")
	}
	quick.Lock()
	running, err := quickTerminal(ctx, d.Terminal, thread)
	if err != nil {
		quick.Unlock()
		return Result{}, err
	}
	if running != nil && atPrompt(ctx, d, running.GetId()) {
		quick.Unlock()
		if err := typeRun(ctx, d, running.GetId(), run); err != nil {
			return Result{}, err
		}
		return quickRunResult(thread, running.GetId(), "thread "+thread+"'s quick terminal is "+running.GetId()+"; ran the command in it"), nil
	}
	c := uctx.With(ContextThread, thread)
	owner, err := shellOwner(ctx, d.Project, d.Thread, c, "", "", "the quick terminal belongs to a thread")
	if err != nil {
		quick.Unlock()
		return Result{}, err
	}
	labels, msg := termlabel.QuickShell(owner.thread, owner.project, owner.worktree), "created thread "+thread+"'s quick terminal "
	if running != nil {
		// Busy: never typed into a command that is running; a new shell of the thread runs it.
		labels, msg = termlabel.Shell(owner.thread, owner.project, owner.worktree), "thread "+thread+"'s quick terminal "+running.GetId()+" is busy; created terminal "
	}
	t, err := d.Terminal.Create(ctx, CreateTerminalParams{Argv: defaultShell(), Cwd: owner.cwd, Labels: labels})
	quick.Unlock()
	if err != nil {
		return Result{}, err
	}
	msg += t.GetId()
	if running != nil {
		tab, err := openTerminalTab(ctx, d.Layout, c, owner.thread, t.GetId(), "", wantsFocus(c, a))
		if err != nil {
			return Result{}, err
		}
		msg += tab
	}
	if err := typeRun(ctx, d, t.GetId(), run); err != nil {
		return Result{}, err
	}
	return quickRunResult(thread, t.GetId(), msg+" and ran the command in it"), nil
}

func quickRunResult(thread, terminal, msg string) Result {
	return Result{Message: msg, JSON: QuickResult{ThreadID: thread, TerminalID: terminal}}
}

// ensureQuick returns thread's running quick terminal, starting one in the thread's checkout
// when it has none (created). quick serializes it with terminal.quick --run and
// terminal.new --replace, so a thread never gets two.
func ensureQuick(ctx context.Context, d TerminalDeps, quick *sync.Mutex, uctx Context, thread string) (*v1.Terminal, bool, error) {
	quick.Lock()
	defer quick.Unlock()
	running, err := quickTerminal(ctx, d.Terminal, thread)
	if err != nil {
		return nil, false, err
	}
	if running != nil {
		return running, false, nil
	}
	c := uctx
	c.ActiveThreadID = thread
	owner, err := shellOwner(ctx, d.Project, d.Thread, c, "", "", "the quick terminal needs a thread")
	if err != nil {
		return nil, false, err
	}
	if owner.thread == "" {
		return nil, false, connect.NewError(connect.CodeFailedPrecondition, errors.New("no thread "+thread))
	}
	res, err := d.Terminal.Create(ctx, CreateTerminalParams{
		Argv: defaultShell(), Cwd: owner.cwd, Labels: termlabel.QuickShell(owner.thread, owner.project, owner.worktree),
	})
	if err != nil {
		return nil, false, err
	}
	return res, true, nil
}
