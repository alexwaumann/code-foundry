package daemon

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Plugin companions are user shells, distinct from plugin-owned terminals.
// The first open creates the shell and its tab as one serialized operation.
// All subsequent lookups use the layout, including after plugin restarts.
type pluginCompanions struct {
	emitter   command.Emitter
	mu        sync.Mutex
	layout    layoutstore.Store
	terminals terminal.Store
	threads   func() *thread.Snapshot
}

// Layout focus selects the pane. The intent puts the keyboard in xterm.
func (c *pluginCompanions) focus(id string) {
	if c.emitter != nil {
		c.emitter.Emit(&v1.UiIntent{Intent: &v1.UiIntent_FocusTerminal_{FocusTerminal: &v1.UiIntent_FocusTerminal{TerminalId: id}}})
	}
}

func (c *pluginCompanions) Companion(ctx context.Context, r plugin.CompanionRequest) (pageapi.CompanionState, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	missing := pageapi.CompanionState{State: "missing"}
	if r.Link == "" || !r.Op.Valid() {
		return missing, fmt.Errorf("invalid companion request")
	}
	if err := ctx.Err(); err != nil {
		return missing, err
	}
	st := c.layout.Snapshot().State
	if tb, hidden := core.FindCompanion(st, r.Link); tb != nil {
		state := pageapi.CompanionState{State: "open", Retained: !tb.IsLinked() || tb.Stays}
		if hidden {
			state.State = "hidden"
		}
		if r.Op == pluginsdk.CompanionStatus {
			return state, nil
		}
		if r.Op == pluginsdk.CompanionDetach {
			_, err := c.layout.Apply(ctx, &core.SetTabParams{DetachCompanion: r.Link}, layoutstore.ApplyOptions{})
			return missing, err
		}
		if _, err := c.layout.Apply(ctx, &core.OpenSurface{ResumeCompanion: r.Link}, layoutstore.ApplyOptions{}); err != nil {
			return missing, err
		}
		// A reset may have replaced the shell since the original snapshot.
		now, hidden := core.FindCompanion(c.layout.Snapshot().State, r.Link)
		if now == nil || hidden {
			return missing, fmt.Errorf("terminal is no longer open")
		}
		c.focus(now.Params[core.TerminalParam])
		return pageapi.CompanionState{State: "open", Retained: !now.IsLinked() || now.Stays}, nil
	}
	switch r.Op {
	case pluginsdk.CompanionStatus:
		return missing, nil
	case pluginsdk.CompanionOpen:
	default:
		return missing, fmt.Errorf("no linked terminal for this task")
	}

	// A global surface never borrows the application's focused thread.
	spec := terminal.Spec{Argv: loginShell()}
	if r.ThreadID != "" {
		th, ok := c.threads().Thread(r.ThreadID)
		if !ok || !th.ArchivedAt.IsZero() || th.WorktreePath == "" {
			return missing, fmt.Errorf("linked thread has no active checkout")
		}
		spec.Cwd = th.WorktreePath
		spec.Labels = termlabel.Shell(th.ID, th.ProjectID, th.WorktreePath)
	} else {
		home, err := os.UserHomeDir()
		if err != nil {
			return missing, fmt.Errorf("home directory unavailable")
		}
		spec.Cwd = home
		spec.Labels = termlabel.Free()
	}
	tm, err := c.terminals.Create(ctx, spec)
	if err != nil {
		return missing, fmt.Errorf("could not start the terminal")
	}
	tab := &core.Tab{Kind: "terminal", Thread: r.ThreadID, Params: map[string]string{
		core.TerminalParam: tm.ID, core.CompanionParam: r.Link, core.CompanionPluginParam: r.Label,
	}}
	err = c.place(ctx, st, r.Instance, tab)
	if err != nil {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = terminal.KillAndRemove(cleanup, c.terminals, tm.ID)
		return missing, fmt.Errorf("could not place the terminal: %w", err)
	}
	c.focus(tm.ID)
	return pageapi.CompanionState{State: "open", Retained: r.ThreadID == ""}, nil
}

// Place a new shell beside the originating surface when there is room.
// Otherwise use normal placement. An existing tab always stays where moved.
func (c *pluginCompanions) place(ctx context.Context, st *core.State, instance string, tb *core.Tab) error {
	if sp := st.Space(st.CurrentSpace); sp != nil {
		for _, p := range core.Panes(sp.Root) {
			if active := p.ActiveTab(); active != nil && active.Key == "plugin:"+instance {
				// A tall, narrow dashboard and its terminal both need the
				// full column. Prefer a side split only when the widths fit.
				vp := c.layout.Viewport()
				r := core.Rects(sp.Root, vp.Width, vp.Height).Rects[p.ID]
				edges := []core.Edge{core.Right, core.Bottom}
				if r.W < core.PaneMinW+core.Gutter+core.TerminalMinW {
					if r.H < core.PaneMinH+core.Gutter+core.TerminalMinH {
						// Neither split fits locally. Let normal placement reuse
						// a terminal pane instead of squeezing the rest of the space.
						break
					}
					edges[0], edges[1] = edges[1], edges[0]
				}
				for _, edge := range edges {
					_, err := c.layout.Apply(ctx, &core.SplitPane{Pane: p.ID, Edge: edge, Tab: tb, Focus: true}, layoutstore.ApplyOptions{})
					if errors.Is(err, core.ErrNotFound) {
						break
					}
					if !errors.Is(err, core.ErrNoRoom) {
						return err
					}
				}
				break
			}
		}
	}
	_, err := c.layout.Apply(ctx, &core.OpenSurface{Tab: tb, Focus: true}, layoutstore.ApplyOptions{})
	return err
}
