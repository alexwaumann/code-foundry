package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// FrontendCall comes from the shell. Only the command and its JSON argument
// object originate in the page. Reads and gestures have separate channels.
type FrontendCall struct {
	Instance, Binding string
	Version           uint64
	Command, ArgsJSON string
	ReadOnly          bool
	Interactive       bool
	ConfirmationID    string
	Approved          bool
}

// FrontendResult distinguishes a command that ran from a pending confirmation.
type FrontendResult struct {
	pluginsdk.CommandResult
	Asked        bool
	Confirmation *FrontendConfirmation
}

type pageCaller struct {
	in    *instance
	page  *FrontendPage
	actor *actor
	uctx  pluginsdk.UiContext
	op    pageapi.Operation
}

// authorizePage checks that the document is the one mounted and that a page may run
// the command, before any lookup in
// shared caches. A restart can reuse an instance name and revision.
func (m *Manager) authorizePage(req FrontendCall) (pageCaller, error) {
	in := m.surf.lookup(req.Instance)
	if in == nil {
		return pageCaller{}, staleVersionError{}
	}
	in.mu.Lock()
	pg, uctx := in.frontend, in.pctx
	live := pg != nil && len(in.watchers) > 0 && in.state.Phase == PhaseLive && in.version == req.Version && req.Binding != "" && req.Binding == in.page.id()
	in.mu.Unlock()
	if !live {
		return pageCaller{}, staleVersionError{}
	}
	m.mu.Lock()
	e := m.entries[in.plugin]
	if e == nil || e.state != StateRunning || e.actor == nil || e.actor.frontend != pg.owner {
		m.mu.Unlock()
		return pageCaller{}, staleVersionError{}
	}
	a := e.actor
	m.mu.Unlock()
	allowed := pg.Commands
	if req.ReadOnly {
		allowed = pg.Reads
	}
	op, ok := m.operations[req.Command]
	if !ok || (op.Kind == pageapi.Read) != req.ReadOnly || !slices.Contains(allowed, req.Command) || (op.Needs == pageapi.LinkedThread && uctx.ThreadID == "") {
		return pageCaller{}, fmt.Errorf("%w: this page cannot run %q", ErrFailedPrecondition, req.Command)
	}
	if !a.pageCalls.allow(m.opts.Now(), 32) {
		return pageCaller{}, fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.Unavailable, "too many plugin page commands"))
	}
	return pageCaller{in: in, page: pg, actor: a, uctx: uctx, op: op}, nil
}

// call is req as its provider gets it.
func (g pageCaller) call(req FrontendCall) pageCall {
	return pageCall{args: req.ArgsJSON, plugin: true, thread: g.uctx.ThreadID}
}

// pageFields decodes the exact public argument names, including the
// distinction between an omitted field and an explicitly empty value.
func pageFields(req FrontendCall, op pageapi.Operation, into map[string]any) (map[string]json.RawMessage, error) {
	fields, err := argFields(req.Command, req.ArgsJSON, op.Args())
	if err != nil {
		return nil, err
	}
	for name, raw := range fields {
		if err := decodeArg(req.Command, name, raw, into[name]); err != nil {
			return nil, err
		}
	}
	return fields, nil
}

// CallFrontend runs one operation on a mounted page.
func (m *Manager) CallFrontend(ctx context.Context, req FrontendCall) (FrontendResult, error) {
	if req.Interactive && req.ReadOnly {
		return FrontendResult{}, fmt.Errorf("%w: a read cannot ask for confirmation", ErrInvalidArgument)
	}
	if req.ConfirmationID != "" && (!req.Interactive || pluginsdk.CompanionOp(req.Command).Valid()) ||
		req.Approved && req.ConfirmationID == "" {
		return FrontendResult{}, fmt.Errorf("%w: invalid confirmation", ErrInvalidArgument)
	}
	g, err := m.authorizePage(req)
	if err != nil {
		return FrontendResult{}, err
	}
	in, pg, a, uctx, spec := g.in, g.page, g.actor, g.uctx, g.op
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	select {
	case <-pg.done:
		return FrontendResult{}, staleVersionError{}
	case <-pg.owner.stop:
		return FrontendResult{}, staleVersionError{}
	default:
	}
	go func() {
		select {
		case <-pg.done:
			cancel()
		case <-pg.owner.stop:
			cancel()
		case <-ctx.Done():
		}
	}()
	if spec.Kind == pageapi.Navigation {
		return m.navigate(ctx, g, req)
	}
	if op := pluginsdk.CompanionOp(req.Command); op.Valid() {
		return a.pageCompanion(ctx, in, req, op)
	}
	if req.ReadOnly {
		p, ok := m.providers[req.Command]
		if !ok {
			return FrontendResult{}, fmt.Errorf("%w: %s is unavailable", ErrFailedPrecondition, req.Command)
		}
		r, err := m.open(p, g.call(req))
		if err != nil {
			return FrontendResult{}, err
		}
		asking := ctx
		if spec.WhileOpen {
			asking = WithOpenPage(ctx, pg.open())
		}
		result := r.run(asking)
		if result.Err != nil {
			return FrontendResult{}, result.Err
		}
		return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: result.Data}}, nil
	}
	act, err := m.action(spec, g.call(req), a.caller(uctx))
	if err != nil {
		return FrontendResult{}, err
	}
	if !req.Interactive {
		return actHeadless(ctx, a, uctx, act)
	}
	act, finish, err := pg.actions.begin(req, act, m.opts.Now())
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
		asked, ok := a.askUser(q.confirm.err, pluginsdk.InvokeParams{Command: act.key.op, Args: q.confirm.args, Context: uctx, Confirm: pluginsdk.ConfirmAsk})
		if ok {
			return FrontendResult{CommandResult: pluginsdk.CommandResult{Message: asked.Message}, Asked: true}, nil
		}
		a.m.invokeFailed(act.by, act.key.op, q.confirm.err)
	}
	return FrontendResult{}, fmt.Errorf("%w: %s asks the user first: %s", ErrFailedPrecondition, act.key.op, q.Message)
}
