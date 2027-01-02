package command

import (
	"context"
	"errors"
	"reflect"

	"connectrpc.com/connect"

	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ember.open shows Ember: its chat, which is a thread's tab, and with --task its Board beside the
// chat, scrolled to the task. A side chat is for later (docs/PLUGIN-VIEWS.md section 10).

// tabEmberBoard is the Board's tab kind (internal/layout/identity.go), and emberBoardTask the
// param that names the task it scrolls to.
const (
	tabEmberBoard  = "ember.board"
	emberBoardTask = "task"
)

func emberOpen(d EmberDeps) Command {
	return Command{
		Name: "ember.open", Page: &PageAction{Changes: []string{"layout.get"}, Navigation: true}, Title: "Show Ember", Category: emberCategory,
		JSON: reflect.TypeFor[pageapi.NavigationResult](),
		Description: "Show Ember's chat, in a tab of its own (--pane with --index, --beside a tab or a pane with --edge, or " +
			"--outer); with --task, its Board beside the chat too, scrolled to that task. From inside a thread it opens without " +
			"taking the user's focus unless --focus.",
		Args: append([]ArgSpec{
			{Name: "task", Type: String, ID: EmberTaskID, Description: "Show this task on the Board (t-…; a unique suffix of 4+ characters)"},
		}, placeArgsFocusForPages()...),
		NoPalette: true, NoKeybinding: true,
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			l := layout{store: d.Layout}
			snap, err := l.state()
			if err != nil {
				return Result{}, err
			}
			thread := d.Ember.Snapshot().Status.ThreadID
			if !d.Ember.Snapshot().Status.Enabled || thread == "" {
				return Result{}, connect.NewError(connect.CodeFailedPrecondition, errors.New("it is off: turn Ember on in Settings › Ember first"))
			}
			task := a.String("task")
			if task != "" {
				if _, ok := d.Ember.Snapshot().Task(task); !ok {
					return Result{}, noEmberTask(task)
				}
			}
			p, err := l.place(snap.State, a, "")
			if err != nil {
				return Result{}, err
			}
			if a.Has("size") {
				return Result{}, InvalidArg("size", "Ember's chat opens at the size a thread's tab has")
			}
			focus := wantsFocus(uctx, a)
			c, err := l.take(ctx, uctx, &core.OpenThread{Thread: thread, Pane: p.Pane, Index: p.Index, Edge: p.Edge, Focus: focus && task == ""}, focus)
			if err != nil {
				return Result{}, err
			}
			// The chat takes the focus, or with a task the Board beside it: the result is about that one.
			res := navigated(Result{}, c.Result.Existing, focus, c.Result.Tab, c.Rev)
			msg := "Ember's chat is open"
			if task != "" {
				tb := &core.Tab{Kind: tabEmberBoard, Thread: thread, Params: map[string]string{emberBoardTask: task}}
				b, err := l.take(ctx, uctx, &core.OpenSurface{Tab: tb, Focus: focus, User: uctx.FromUser(), By: uctx.AskingThread()}, focus)
				if err != nil {
					return Result{}, err
				}
				res = navigated(Result{}, b.Result.Existing, focus, b.Result.Tab, b.Rev)
				msg = "Ember's Board is open at task " + task
			}
			res.Message = msg
			return res, nil
		},
	}
}
