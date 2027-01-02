package plugin

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// FrontendCall comes from the shell. Only the command and its JSON argument
// object originate in the page. Reads and gestures have separate channels.
type FrontendCall struct {
	Instance, Binding string
	Version           uint64
	Command, ArgsJSON string
	// Select is the fields that a read wants (selection), none for the whole value.
	Select         []string
	ReadOnly       bool
	Interactive    bool
	ConfirmationID string
	Approved       bool
	// Yes is the page's own to a command's question (command.Yes).
	Yes bool
	// Ask opens the command's dialog in the app (command.Ask).
	Ask bool
	// Pick has the user pick in the command's picker (command.Pick).
	Pick bool
	// Prefetch is for a read that nobody needs yet (resourcePool.prefetch).
	Prefetch bool
	// Window is a call that the app's window relays from its page: only then is the page a view
	// on screen, whose File tab's file is the one it edits (viewFile). plugin check and plugin act
	// call a page's operations for whoever runs them, a thread too, and so the tab's file is
	// none of theirs.
	Window bool
	// Tab is the layout tab that the window shows the page in, for a call it relays (Window): a
	// file that the user showed in that tab is its view's to read (FileGrants).
	Tab string
	// Reask: the page's act on CommandService.Invoke, whose yes is asked again when what it was
	// given for has changed before it runs (actionCaller.reask). Never from the wire.
	Reask bool
}

// FrontendResult distinguishes an operation that ran from a pending confirmation, which is
// for the window and never for the page.
type FrontendResult struct {
	pluginsdk.CommandResult
	Asked        bool
	Confirmation *FrontendConfirmation
	// LayoutRevision and LayoutTab are ActionResult's, for the window that the page is in.
	LayoutRevision int64
	LayoutTab      string
	// Undo is ActionResult's, for the window to offer: the act was the user's click.
	Undo *pageapi.Undo
}

type pageCaller struct {
	in    *instance
	page  *openPage
	actor *actor
	// name is what the user knows the plugin by.
	name string
	uctx pluginsdk.UiContext
	op   pageapi.Operation
	// file is that of the File tab that the page draws, where its links lead, for an action and a
	// read on it (pageapi.OwnFile): viewFile.
	file string
	// grant is the file of that tab that the user showed to the page, which pages may not read
	// (FileGrants); nil for none.
	grant fsx.Grant
}

// ErrNotRun is a page's call that the daemon refused before any of it ran, as the page that it
// names is not the one mounted any more: for a moment after a restart, or after the plugin's run
// changed. The window may send it again once it has the page of the next run. A refusal by the
// call's command, or of an answer to a question, is never one.
var ErrNotRun = errors.New("nothing of the call ran")

// notRunError is a refusal of a page's call before any of it ran (ErrNotRun), in its own words.
type notRunError struct{ error }

func (e notRunError) Is(target error) bool { return target == ErrNotRun }

func (e notRunError) Unwrap() error { return e.error }

// notRunIfStale is err, a refusal of req before any of it ran, marked ErrNotRun when its page was
// not the one mounted. Never that of an answer to a question: the act that it answers began, and
// asked, and the window does not send it again by itself.
func notRunIfStale(req FrontendCall, err error) error {
	if req.ConfirmationID == "" && errors.As(err, new(staleVersionError)) {
		return notRunError{err}
	}
	return err
}

// authorizePage checks that the document is the one mounted and that a page may run
// the command, before any lookup in
// shared caches. A restart can reuse an instance name and revision.
func (m *Manager) authorizePage(req FrontendCall) (pageCaller, error) {
	g, err := m.callingPage(req)
	if err != nil {
		return pageCaller{}, err
	}
	if g.op, err = m.pageOperation(g, req.Command, req.ReadOnly); err != nil {
		return pageCaller{}, err
	}
	// An action has it too: file.write without text saves the tab's file, and file.write is any
	// page's. Only for the window's own pages: a call made for somebody else gets none.
	if req.Window {
		g.grant = m.fileGrant(req.Tab, g.in, g.uctx.Path)
		if g.op.Needs == pageapi.OwnFile || g.op.Kind != pageapi.Read {
			g.file = m.viewFile(g.uctx.Path, g.grant)
		}
	}
	// The window limits prefetches, and they take nothing from the calls the page needs.
	if !req.Prefetch {
		if err := m.countPageCall(g); err != nil {
			return pageCaller{}, err
		}
	}
	return g, nil
}

// callingPage is the page that req names, if it is still the one mounted.
func (m *Manager) callingPage(req FrontendCall) (pageCaller, error) {
	in := m.surf.lookup(req.Instance)
	if in == nil {
		return pageCaller{}, staleVersionError{}
	}
	in.mu.Lock()
	pg, uctx, session := in.open, in.pctx, in.page.session
	live := pg != nil && len(in.watchers) > 0 && in.state.Phase == PhaseLive && pg.first <= req.Version && req.Version <= in.version && req.Binding != "" && req.Binding == in.page.id()
	in.mu.Unlock()
	if !live {
		return pageCaller{}, staleVersionError{}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entries[in.plugin]
	if e == nil || e.state != StateRunning || e.actor == nil || e.actor.pageSession != session {
		return pageCaller{}, staleVersionError{}
	}
	return pageCaller{in: in, page: pg, actor: e.actor, name: displayName(e.manifest), uctx: uctx}, nil
}

// MountedPage is the page that req names while it is mounted: open ends with the page.
func (m *Manager) MountedPage(req FrontendCall) (open context.Context, err error) {
	g, err := m.callingPage(req)
	if err != nil {
		return nil, notRunIfStale(req, err)
	}
	return g.page.open(), nil
}

// pageOperation is the operation called name, if g's page may run it.
func (m *Manager) pageOperation(g pageCaller, name string, readOnly bool) (pageapi.Operation, error) {
	op, ok := m.operations[name]
	if !ok || (op.Kind == pageapi.Read) != readOnly || !offers(op, g.uctx) {
		return op, fmt.Errorf("%w: this page cannot run %q%s", ErrFailedPrecondition, name, NowCalled(name))
	}
	return op, nil
}

func (m *Manager) countPageCall(g pageCaller) error {
	if !g.actor.pageCalls.allow(m.opts.Now(), 32) {
		return fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.Unavailable, "too many plugin page commands"))
	}
	return nil
}

// viewFile is the file of the File tab that a view of path draws (the instance's, from the target
// that the window gave for the tab), where its links lead now: what the view's operations on it
// may touch (pageapi.OwnFile). "" for a view of no file, and for one that pages may not read now,
// as when a link was moved to a key since the tab opened, unless the user showed it in the tab
// (grant).
func (m *Manager) viewFile(path string, grant fsx.Grant) string {
	if path == "" {
		return ""
	}
	real := fsx.RealPath(path)
	if m.opts.FileRefused != nil && m.opts.FileRefused(real) && (grant == nil || !grant.Covers(real)) {
		return ""
	}
	return real
}

// fileGrant is what the user showed of the file at path to in's page in the File tab called tab,
// or nil.
func (m *Manager) fileGrant(tab string, in *instance, path string) fsx.Grant {
	if m.opts.FileGrants == nil || tab == "" || path == "" {
		return nil
	}
	return m.opts.FileGrants.Grant(tab, SurfaceKind(in.plugin, in.surfaceID), path)
}

// grantedReads are the reads that have the file that the user showed in a tab, beside what a
// page reads (pageCall.grant): what it is, and its contents, as text or by address. file.edit,
// file.unsaved, file.write and file.discard have it as the tab's file (viewFile). Nothing else
// does: not its folder, nor a search, nor another file.
var grantedReads = map[string]bool{pageapi.FileStat.Name: true, pageapi.FileRead.Name: true}

// call is req as its provider gets it.
func (g pageCaller) call(req FrontendCall) pageCall {
	call := pageCall{args: req.ArgsJSON, fields: req.Select, plugin: g.in.plugin, thread: g.uctx.ThreadID, file: g.file}
	if grantedReads[req.Command] {
		call.grant = g.grant
	}
	return call
}

// callLimit is how long a page's call of op may take, the relay's and the run of its action
// alike (PageAction.Run), so that the two cannot differ: Options.CallTime, or what the operation
// declares that it takes, so that the command's own limits end it first. A call with ask or pick
// has none: it waits for the user in the app's dialog as long as they take.
func (m *Manager) callLimit(op pageapi.Operation) time.Duration {
	if t := op.Takes(); t > 0 {
		return t
	}
	return m.opts.CallTime
}

// CallFrontend runs one operation on a mounted page.
func (m *Manager) CallFrontend(ctx context.Context, req FrontendCall) (FrontendResult, error) {
	if req.Prefetch && !req.ReadOnly {
		return FrontendResult{}, notPrefetched(req.Command)
	}
	if req.Interactive && req.ReadOnly {
		return FrontendResult{}, fmt.Errorf("%w: a read cannot ask for confirmation", ErrInvalidArgument)
	}
	if len(req.Select) > 0 && !req.ReadOnly {
		return FrontendResult{}, fmt.Errorf("%w: only a read takes select", ErrInvalidArgument)
	}
	key, open, byKey := companionCall(req)
	if req.ConfirmationID != "" && (!req.Interactive || byKey) ||
		req.Approved && req.ConfirmationID == "" {
		return FrontendResult{}, fmt.Errorf("%w: invalid confirmation", ErrInvalidArgument)
	}
	g, err := m.authorizePage(req)
	if err != nil {
		return FrontendResult{}, notRunIfStale(req, err)
	}
	in, pg, a, uctx, spec := g.in, g.page, g.actor, g.uctx, g.op
	var cancel context.CancelFunc
	if req.Ask || req.Pick || spec.WaitsForUser() {
		ctx, cancel = context.WithCancel(ctx)
	} else {
		ctx, cancel = context.WithTimeout(ctx, m.callLimit(spec))
	}
	defer cancel()
	select {
	case <-pg.done:
		return FrontendResult{}, notRunIfStale(req, staleVersionError{})
	case <-pg.stop:
		return FrontendResult{}, notRunIfStale(req, staleVersionError{})
	default:
	}
	// What the page reads ends with it. An action has begun, and stopping it halfway would leave
	// nobody able to say what it did: it goes on, and the window tells the user how it ended.
	if req.ReadOnly {
		go func() {
			select {
			case <-pg.done:
				cancel()
			case <-pg.stop:
				cancel()
			case <-ctx.Done():
			}
		}()
	}
	if byKey {
		return a.pageCompanion(ctx, in, req, key, open)
	}
	if req.Prefetch {
		return FrontendResult{}, m.prefetchResource(ctx, req.Command, g.call(req))
	}
	if req.ReadOnly {
		asking := ctx
		if spec.ForOpenPage {
			asking = WithOpenPage(ctx, pg.open())
		}
		result := m.readResource(asking, req.Command, g.call(req))
		if result.Err != nil {
			return FrontendResult{}, result.Err
		}
		return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: result.Data}}, nil
	}
	by := a.caller(uctx)
	by.name, by.window, by.yes, by.ask, by.pick, by.reask = g.name, req.Interactive, req.Yes, req.Ask, req.Pick, req.Reask
	// The tab's file, which the daemon knows and the page never says: only a view's own call has it.
	by.context.ViewFile = g.file
	// The page as the user knows it, and the thread of its tab, where what it does on its own shows.
	by.context.PageName, by.context.PageThread = g.name, uctx.ThreadID
	if req.Window {
		by.context.ViewTab = req.Tab
	}
	act, err := m.action(spec, g.call(req), by)
	if err != nil {
		return FrontendResult{}, err
	}
	if !req.Interactive {
		return actHeadless(ctx, a, uctx, act)
	}
	act, finish, err := pg.actions.begin(req, act)
	if err != nil {
		return FrontendResult{}, err
	}
	if act == nil {
		return FrontendResult{CommandResult: pluginsdk.CommandResult{Message: "Action declined"}}, nil
	}
	res, err := act.Run(ctx)
	finish(res.Question)
	if err != nil {
		return FrontendResult{}, err
	}
	return FrontendResult{
		CommandResult: pluginsdk.CommandResult{Message: res.Message, JSON: res.Data, ExitCode: res.ExitCode},
		Asked:         res.Question != nil, Confirmation: res.Question,
		LayoutRevision: res.LayoutRevision, LayoutTab: res.LayoutTab, Undo: res.Undo,
	}, nil
}

// actHeadless runs an action of a page that no window shows, as the CLI inspects one. A
// command's question goes to the user as it does for a plugin's program. Any other needs the
// window.
func actHeadless(ctx context.Context, a *actor, uctx pluginsdk.UiContext, act *PageAction) (FrontendResult, error) {
	res, err := act.Run(ctx)
	if err != nil {
		return FrontendResult{}, err
	}
	out := pluginsdk.CommandResult{Message: res.Message, JSON: res.Data, ExitCode: res.ExitCode}
	q := res.Question
	if q == nil {
		return FrontendResult{CommandResult: out}, nil
	}
	if q.confirm != nil {
		asked, ok := a.askUser(q.confirm.err, pluginsdk.InvokeParams{Command: q.confirm.command, Args: q.confirm.args, Context: uctx, Confirm: pluginsdk.ConfirmAsk})
		if ok {
			return FrontendResult{CommandResult: pluginsdk.CommandResult{Message: asked.Message}, Asked: true}, nil
		}
		a.m.invokeFailed(act.by, q.confirm.command, q.confirm.err)
	}
	return FrontendResult{}, fmt.Errorf("%w: %s asks the user first: %s", ErrFailedPrecondition, act.key.op, q.Message)
}
