package command

import (
	"context"
	"fmt"
	"reflect"

	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// threadInfoSetting is settings.KeyThreadInfo (internal/store/settings imports this package).
const threadInfoSetting = "layout.thread_info"

// ThreadInfoResult is thread.info's --json.
type ThreadInfoResult struct {
	Revision int64  `json:"revision" doc:"The layout's revision after the change."`
	ThreadID string `json:"threadId"`
	Open     bool   `json:"open" doc:"The card is shown now."`
}

// threadInfoCommand is thread.info: shows or hides one thread's info card, kept with the thread
// in the layout. The window's own: its key and the header's button (bare, the toggle) are presented in the window, which knows whether the pane has room for the
// card, and runs this with --open or --open=false when it does; without room it shows the card
// as a temporary overlay.
func (l layout) threadInfoCommand() Command {
	return Command{
		Name: "thread.info", Title: "Toggle Thread Info", Category: "View",
		Internal: ForWindow,
		JSON:     reflect.TypeFor[ThreadInfoResult](),
		Description: "Show or hide a thread's info card (its checkout, branch and pull requests, git state, shells, related threads, " +
			"MCP servers, context and usage) beside its conversation. The choice is kept with the thread across panes, spaces and " +
			"restarts; a thread never toggled follows the setting layout.thread_info. Default: toggle.",
		Args: []ArgSpec{
			layoutThreadArg(false),
			{Name: "open", Type: Bool, Description: "Show it (true) or hide it (false); default: the opposite of now"},
		},
		Keybindings: []string{"cmd+shift+i"},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			snap, err := l.state()
			if err != nil {
				return Result{}, err
			}
			thread := a.String("thread")
			if thread == "" {
				_, p, err := focused(snap.State, uctx, "thread", "thread")
				if err != nil {
					return Result{}, err
				}
				if p.ActiveTab() == nil || p.ActiveTab().Thread == "" {
					return Result{}, InvalidArg("thread", "the focused tab belongs to no thread: name one")
				}
				thread = p.ActiveTab().Thread
			} else if thread, err = l.threadID(ctx, uctx, a); err != nil {
				return Result{}, err
			}
			open := a.Bool("open")
			if !a.Has("open") {
				open = !l.infoShown(ctx, snap.State, thread)
			}
			c, err := l.apply(ctx, &core.SetInfo{Thread: thread, Open: open}, true)
			if err != nil {
				return Result{}, err
			}
			word := "hidden"
			if open {
				word = "shown"
			}
			out := layoutResult(uctx, c, fmt.Sprintf("thread %s's info card is %s", thread, word))
			out.JSON = ThreadInfoResult{Revision: int64(c.Rev), ThreadID: thread, Open: open}
			return out, nil
		},
	}
}

// infoShown is whether thread shows its info card now: its own choice, else the setting
// layout.thread_info (shown when it cannot be read).
func (l layout) infoShown(ctx context.Context, st *core.State, thread string) bool {
	if ts := st.Threads[thread]; ts != nil && ts.Info != nil {
		return *ts.Info
	}
	if l.settings == nil {
		return true
	}
	res, err := l.settings.Get(ctx)
	if err != nil {
		return true
	}
	v, ok := res.GetValues()[threadInfoSetting]
	return !ok || v != "false"
}
