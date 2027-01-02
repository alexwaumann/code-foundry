package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// terminal.open in the window's layout: the terminal's tab, opened by the placement rules when
// it has none (linked to the terminal's thread, else unlinked in the focused pane). A thread's
// quick terminal opens under its thread, whose tab is the one that opens.

// UIOption configures RegisterUI.
type UIOption func(*uiOptions)

type uiOptions struct {
	layout    layoutstore.Store
	terminals TerminalBackend
}

// WithTerminalTabs gives terminal.open the layout and the terminals it reads the labels of.
// Without them it only sends FocusTerminal, which moves the keyboard to a terminal tab that is open.
func WithTerminalTabs(l layoutstore.Store, terms TerminalBackend) UIOption {
	return func(o *uiOptions) { o.layout, o.terminals = l, terms }
}

func (o uiOptions) openTerminalCommand(r *Registry, e Emitter) Command {
	return Command{
		Name:      "terminal.open",
		NoPalette: true,
		Title:     "Open Terminal",
		Description: "Open a terminal's tab, or focus it when it is open: by the placement rules (--pane: in that pane). A quick " +
			"terminal opens under its thread. From inside a thread it opens without taking the user's focus unless --focus.",
		Category:     "Terminal",
		NoKeybinding: true,
		JSON:         reflect.TypeFor[pageapi.NavigationResult](),
		Args: []ArgSpec{
			{Name: "terminal", Type: String, Required: true, Positional: true, Context: ContextTerminal, ID: TerminalID, Description: "Terminal id" + IDHelp},
			notForPages(paneIDArg("pane", "A terminal with no tab opens it in this pane (the pane's + menu); an open tab is shown where it is")),
			focusArg,
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			id, focus := a.String("terminal"), wantsFocus(uctx, a)
			if err := r.known(ctx, TerminalID, id); err != nil {
				return Result{}, err
			}
			tab, existing, err := o.openTerminalTab(ctx, id, a.String("pane"), focus)
			if err != nil {
				return Result{}, err
			}
			res := Result{Message: tab, JSON: pageapi.NavigationResult{Existing: existing, Focused: focus}}
			// The keyboard goes by this intent, not by the commit (openTerminalTab applies no
			// layoutstore.ApplyOptions.Keyboard): it takes a quick terminal's xterm rather than its
			// thread's prompt, closes a sheet over the window, and waits for the terminal's tab.
			// One message moves one focus.
			if focus {
				sent := EmitTo(e, &v1.UiIntent{Intent: &v1.UiIntent_FocusTerminal_{
					FocusTerminal: &v1.UiIntent_FocusTerminal{TerminalId: id},
				}})
				res.Message = cmp.Or(tab, "asked for terminal "+id) + "; " + sent.windows()
			}
			return res, nil
		},
	}
}

// notForPages is arg without a counterpart in the page operation of the command's name.
func notForPages(arg ArgSpec) ArgSpec {
	arg.CLIOnly = true
	return arg
}

// openTerminalTab shows terminal id's tab, or its quick terminal's thread, and reports whether
// that tab was open. A terminal with no tab gets one in pane when it is given (a pane's "+"
// menu), else by the placement rules. It returns a phrase for the message.
func (o uiOptions) openTerminalTab(ctx context.Context, id, pane string, focus bool) (said string, existing bool, err error) {
	if o.layout == nil || o.terminals == nil {
		return "", false, nil
	}
	t, err := findTerminal(ctx, o.terminals, id)
	if err != nil {
		return "", false, err
	}
	l := layout{store: o.layout}
	labels := t.GetLabels()
	thread := labels[termlabel.Thread]
	if termlabel.IsQuick(labels) && thread != "" {
		c, err := l.apply(ctx, &core.OpenThread{Thread: thread, Focus: focus}, !focus)
		if err != nil {
			return "", false, err
		}
		if _, err := l.apply(ctx, &core.SetQuick{Thread: thread, Open: true}, !focus); err != nil {
			return "", false, err
		}
		return fmt.Sprintf("opened thread %s's quick terminal %s", thread, id), c.Result.Existing, nil
	}
	tb := &core.Tab{Kind: "terminal", Thread: thread, Params: map[string]string{core.TerminalParam: id}}
	c, err := l.apply(ctx, &core.OpenSurface{Pane: pane, Tab: tb, Focus: focus, User: focus}, !focus)
	if err != nil {
		return "", false, err
	}
	how := "is open"
	if focus {
		how = "has the focus"
	}
	return fmt.Sprintf("terminal %s %s as tab %s in pane %s", id, how, c.Result.Tab, c.Result.Pane), c.Result.Existing, nil
}

// findTerminal returns terminal id (a whole id: the registry resolves a suffix first).
func findTerminal(ctx context.Context, terms TerminalBackend, id string) (*v1.Terminal, error) {
	res, err := terms.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, t := range res {
		if t.GetId() == id {
			return t, nil
		}
	}
	return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("no terminal %s", id))
}
