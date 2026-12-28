package plugin

import (
	"context"
	"fmt"
	"maps"
	"strconv"

	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Navigator provides one declared navigation (pluginsdk/pageapi), whose arguments are an A. D
// is where it can lead: a tab of the app (ToTab), or a thread that the user picks (ToThread). As with an Actor, the manager has checked the arguments against the declaration,
// decides who may go, and does not tell who asks. One that asks the user first is an Asker too.
type Navigator[A, D any] interface {
	// Normalize is a Reader's.
	Normalize(*A) error
	// Find is where it leads. The text of an error is for the page, whose user has not been
	// taken anywhere.
	Find(context.Context, A) (D, error)
}

// ThreadWork is a pull request for a thread that the user picks, or for a new one. The window
// asks which, and does the rest with the commands of the app.
type ThreadWork struct {
	Repo   string
	Number int32
	// Operation is link (thread.pr.link) or task (pr.task).
	Operation string
	// Task is which one of pageapi.PullRequestTaskKind, for a task.
	Task string
	// Thread is the one that the user picked in the page, for a link: the command of the
	// operation's name links it at once, and the window asks nothing.
	Thread string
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
	out, err := m.placeTab(ctx, tb, Placement{Focus: by.window, Merge: merge, Own: by.context.ViewTab})
	if err != nil {
		return stepResult{}, err
	}
	res := ActionResult{Data: m.actionData(op, func() (any, error) {
		return pageapi.NavigationResult{Existing: out.Existing, Focused: out.Focused}, nil
	})}
	if out.Focused && out.Tab != "" {
		res.LayoutRevision, res.LayoutTab = int64(out.Revision), out.Tab
	}
	return stepResult{ActionResult: res}, nil
}

// ToOwnTab provides a navigation to what has a tab of its own, a thread or a terminal, with the
// app's command of the same name, whose JSON is the result. Unlike ToTab's, the tab is never the
// page's thread's. normalize is a Reader's, and nil if the declaration says it all.
func ToOwnTab[A, R any](op pageapi.NavigationOp[A, R], normalize func(*A) error) Provider {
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
			given["focus"] = goesThere(given, by)
			res, err := m.invoke(ctx, by, op.Name, given, false)
			if err != nil {
				m.invokeFailed(by, op.Name, err)
				return stepResult{}, invokeError(err)
			}
			out := ActionResult{Data: m.actionData(op.Operation, func() (any, error) {
				out, ok := res.JSON.(R)
				if !ok {
					return nil, fmt.Errorf("the command %s gave %T", op.Name, res.JSON)
				}
				return out, nil
			})}
			// The tab, only when the navigation took the user's focus: a thread's own tab is named
			// by its layout verb whether or not it did.
			if nav, ok := res.JSON.(pageapi.NavigationResult); ok && nav.Focused {
				out.LayoutRevision, out.LayoutTab = res.LayoutRevision, res.LayoutTab
			}
			return stepResult{ActionResult: out}, nil
		}
		return &PageAction{key: keyOf(op.Operation, args), step: step}, nil
	}}
}

// ToThread provides a navigation that gives a pull request to a thread the user picks. Their
// pick is the answer to its question: the window goes on once the page is found to be there
// still. One that they picked in the page already (ThreadWork.Thread) asks nothing: the
// command does it, as any action's does.
func ToThread[A any](op pageapi.NavigationOp[A, pageapi.None], n Navigator[A, ThreadWork]) Provider {
	return navigation(op, n, func(m *Manager, ctx context.Context, by actionCaller, work ThreadWork) (stepResult, error) {
		if work.Thread != "" {
			args := map[string]string{"repo": work.Repo, "number": strconv.Itoa(int(work.Number)), "thread": work.Thread}
			return namedCommandStep(m, namedCommand{op: op.Operation, name: op.Name}, args, false)(ctx, by)
		}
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

// windowOnly is p for a navigation that nobody but the app's window can end, or an action that
// shows the user something there (AfterClick). Any other caller, as a plugin's backend or a page
// that the CLI calls for, is told so before anything is read for it.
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
