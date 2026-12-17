package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"strconv"

	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Navigator provides one declared navigation (pluginsdk/pageapi), whose arguments are an A. D
// is where it can lead: a tab of the app (ToTab), or what the app's window does (InWindow,
// ToThread). As with an Actor, the manager has checked the arguments against the declaration,
// decides who may go, and does not tell who asks. One that asks the user first is an Asker too.
type Navigator[A, D any] interface {
	// Normalize is a Reader's.
	Normalize(*A) error
	// Find is where it leads. The text of an error is for the page, whose user has not been
	// taken anywhere.
	Find(context.Context, A) (D, error)
}

// Handover is what the app's window does at the end of a navigation, one of these. The page
// hears that it is done, and not what it was.
type Handover struct {
	// OpenURL is an address for the user's browser.
	OpenURL string
	// Copy is a text for the clipboard.
	Copy string
}

// ThreadWork is a pull request for a thread that the user picks, or for a new one. The window
// asks which, and does the rest with the commands of the app.
type ThreadWork struct {
	Repo   string
	Number int32
	// Operation is the last word of the navigation's name: link, ask, explain, fix or task.
	Operation string
	// Task is which one of pageapi.PullRequestTaskKind, for a task.
	Task string
}

// ToTab provides a navigation that opens a tab of the app, or shows it if it is open. Beside a
// page whose tab has a thread, the tab is that thread's too.
func ToTab[A any, R pageapi.None | pageapi.NavigationResult](op pageapi.NavigationOp[A, R], n Navigator[A, *layout.Tab]) Provider {
	return toTab(op, n, false)
}

// IntoTab is ToTab for a navigation that changes only what it names of a tab that is open: a
// param that n leaves out stays as the user has it, and one that is "" goes.
func IntoTab[A any, R pageapi.None | pageapi.NavigationResult](op pageapi.NavigationOp[A, R], n Navigator[A, *layout.Tab]) Provider {
	return toTab(op, n, true)
}

func toTab[A any, R pageapi.None | pageapi.NavigationResult](op pageapi.NavigationOp[A, R], n Navigator[A, *layout.Tab], merge bool) Provider {
	return navigation(op, n, func(m *Manager, ctx context.Context, by actionCaller, tb *layout.Tab) (stepResult, error) {
		tb.Thread = by.context.ActiveThreadID
		return m.openedTab(ctx, op.Operation, by, tb, merge)
	})
}

// openedTab places tb for a page, with the user's focus if they clicked.
func (m *Manager) openedTab(ctx context.Context, op pageapi.Operation, by actionCaller, tb *layout.Tab, merge bool) (stepResult, error) {
	out, err := m.placeTab(ctx, tb, Placement{Focus: by.window, Merge: merge})
	if err != nil {
		return stepResult{}, err
	}
	return stepResult{ActionResult: ActionResult{Data: m.actionData(op, func() (any, error) {
		return pageapi.NavigationResult{Existing: out.Existing, Focused: out.Focused}, nil
	})}}, nil
}

// ToOwnTab provides a navigation to what has a tab of its own, a thread or a terminal, with the
// app's command of the same name. Unlike ToTab's, the tab is never the page's thread's.
// normalize is a Reader's, and nil if the declaration says it all.
func ToOwnTab[A any](op pageapi.NavigationOp[A, pageapi.NavigationResult], normalize func(*A) error) Provider {
	return Provider{op: op.Operation, command: true, act: func(m *Manager, call pageCall) (*PageAction, error) {
		args, err := checkedArgs(op.Operation, call, normalize)
		if err != nil {
			return nil, err
		}
		given, err := commandArgs(args)
		if err != nil {
			return nil, err
		}
		step := func(ctx context.Context, by actionCaller) (stepResult, error) {
			given := maps.Clone(given)
			given["focus"] = strconv.FormatBool(by.window)
			res, err := m.invoke(ctx, by, op.Name, given, false)
			if err != nil {
				m.invokeFailed(by, op.Name, err)
				return stepResult{}, invokeError(err)
			}
			return stepResult{ActionResult: ActionResult{Data: m.actionData(op.Operation, func() (any, error) {
				var tab struct{ Existing bool }
				raw, err := json.Marshal(res.JSON)
				if err == nil {
					err = json.Unmarshal(raw, &tab)
				}
				return pageapi.NavigationResult{Existing: tab.Existing, Focused: by.window}, err
			})}}, nil
		}
		return &PageAction{key: keyOf(op.Operation, args), step: step}, nil
	}}
}

// InWindow provides a navigation that the app's window ends.
func InWindow[A any](op pageapi.NavigationOp[A, pageapi.None], n Navigator[A, Handover]) Provider {
	return navigation(op, n, func(_ *Manager, _ context.Context, _ actionCaller, to Handover) (stepResult, error) {
		return stepResult{ActionResult: ActionResult{Handover: &to}}, nil
	}).windowOnly()
}

// ToThread provides a navigation that gives a pull request to a thread the user picks. Their
// pick is the answer to its question: the window goes on once the page is found to be there
// still.
func ToThread[A any](op pageapi.NavigationOp[A, pageapi.None], n Navigator[A, ThreadWork]) Provider {
	return navigation(op, n, func(_ *Manager, _ context.Context, _ actionCaller, work ThreadWork) (stepResult, error) {
		return stepResult{
			asks: &Question{Thread: &work},
			yes:  func(context.Context, actionCaller) (stepResult, error) { return stepResult{}, nil },
		}, nil
	}).windowOnly()
}

// navigation provides op with n, and arrive takes the user to what n finds.
func navigation[A, R, D any](op pageapi.NavigationOp[A, R], n Navigator[A, D], arrive func(*Manager, context.Context, actionCaller, D) (stepResult, error)) Provider {
	return Provider{op: op.Operation, act: func(m *Manager, call pageCall) (*PageAction, error) {
		args, err := checkedArgs(op.Operation, call, n.Normalize)
		if err != nil {
			return nil, err
		}
		find := func(ctx context.Context, by actionCaller, a A) (stepResult, error) {
			to, err := n.Find(ctx, a)
			if err != nil {
				return stepResult{}, err
			}
			return arrive(m, ctx, by, to)
		}
		return &PageAction{key: keyOf(op.Operation, args), step: askFirst(n, args, find)}, nil
	}}
}

// windowOnly is p for a navigation that nobody but the app's window can end. Any other page,
// as one that the CLI calls for, is told so before anything is read for it.
func (p Provider) windowOnly() Provider {
	act := p.act
	p.act = func(m *Manager, call pageCall) (*PageAction, error) {
		a, err := act(m, call)
		if err != nil {
			return nil, err
		}
		step := a.step
		a.step = func(ctx context.Context, by actionCaller) (stepResult, error) {
			if !by.window {
				return stepResult{}, fmt.Errorf("%w: %s goes on in the app's window, so it takes a click in the page there", ErrFailedPrecondition, p.op.Name)
			}
			return step(ctx, by)
		}
		return a, nil
	}
	return p
}
