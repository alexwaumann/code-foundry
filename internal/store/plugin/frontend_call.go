package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// FrontendCall comes from the shell. Only the command and its JSON argument
// object originate in the page. Reads and gestures have separate channels.
type FrontendCall struct {
	Instance, Binding string
	Version           uint64
	Command, ArgsJSON string
	ReadOnly          bool
}

// FrontendResult distinguishes a command that ran from a pending confirmation.
type FrontendResult struct {
	pluginsdk.CommandResult
	Asked bool
}

type pageGrant struct {
	in    *instance
	page  *FrontendPage
	actor *actor
	uctx  pluginsdk.UiContext
	spec  pluginsdk.PageCommandSpec
}

// authorizePage checks identity and the exact grant before any lookup in
// shared caches. A restart can reuse an instance name and revision.
func (m *Manager) authorizePage(req FrontendCall) (pageGrant, error) {
	in := m.surf.lookup(req.Instance)
	if in == nil {
		return pageGrant{}, staleVersionError{}
	}
	in.mu.Lock()
	pg, uctx := in.frontend, in.pctx
	live := pg != nil && len(in.watchers) > 0 && in.state.Phase == PhaseLive && in.version == req.Version && req.Binding != "" && req.Binding == in.page.id()
	in.mu.Unlock()
	if !live {
		return pageGrant{}, staleVersionError{}
	}
	m.mu.Lock()
	e := m.entries[in.plugin]
	if e == nil || e.state != StateRunning || e.actor == nil || e.actor.frontend != pg.owner {
		m.mu.Unlock()
		return pageGrant{}, staleVersionError{}
	}
	a := e.actor
	m.mu.Unlock()
	allowed := pg.Commands
	if req.ReadOnly {
		allowed = pg.Reads
	}
	spec, ok := pluginsdk.PageCommand(req.Command)
	if !ok || spec.ReadOnly != req.ReadOnly || !slices.Contains(allowed, req.Command) || (spec.Thread && uctx.ThreadID == "") {
		return pageGrant{}, fmt.Errorf("%w: this page cannot run %q", ErrFailedPrecondition, req.Command)
	}
	if !a.pageCalls.allow(m.opts.Now(), 32) {
		return pageGrant{}, fmt.Errorf("%w: too many plugin page commands", ErrFailedPrecondition)
	}
	return pageGrant{in: in, page: pg, actor: a, uctx: uctx, spec: spec}, nil
}

// CallFrontend runs an explicitly granted operation on a mounted page.
func (m *Manager) CallFrontend(ctx context.Context, req FrontendCall) (FrontendResult, error) {
	g, err := m.authorizePage(req)
	if err != nil {
		return FrontendResult{}, err
	}
	in, pg, a, uctx, spec := g.in, g.page, g.actor, g.uctx, g.spec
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
	if spec.Resource {
		q, err := resourceQuery(req, spec)
		if err != nil {
			return FrontendResult{}, err
		}
		result := m.readResource(ctx, q)
		if result.Err != nil {
			return FrontendResult{}, result.Err
		}
		return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: result.Data}}, nil
	}
	if op := pluginsdk.CompanionOp(req.Command); op.Valid() {
		return a.pageCompanion(ctx, in, req, op)
	}
	cmd, ok := m.opts.Commands.Get(req.Command)
	if !ok || cmd.ReadOnly != spec.ReadOnly {
		return FrontendResult{}, fmt.Errorf("%w: %s is unavailable", ErrFailedPrecondition, req.Command)
	}
	args, err := frontendArgs(req.ArgsJSON, cmd, spec)
	if err != nil {
		return FrontendResult{}, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	if spec.Thread {
		args["id"] = uctx.ThreadID
	}
	p := pluginsdk.InvokeParams{Command: req.Command, Args: args, Context: uctx}
	if !req.ReadOnly {
		p.Confirm = pluginsdk.ConfirmAsk
	}

	res, err := a.invokeCommand(ctx, p)
	if err != nil {
		if pluginsdk.ErrorCode(err) == pluginsdk.CodeInvalidParams {
			return FrontendResult{}, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
		}
		return FrontendResult{}, fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
	}
	if !req.ReadOnly {
		// A mutation may return a complete thread to CLI callers. It does
		// not imply permission to read that record from a document.
		res.JSON = nil
	}
	if len(res.Message)+len(res.JSON) > 2<<20 {
		return FrontendResult{}, fmt.Errorf("%w: response exceeds 2 MiB", ErrFailedPrecondition)
	}
	return res, nil
}

// Check the document's scalar types before converting to registry strings.
// Allow only the named fields, even when a future host adds another flag.
// The registry still handles enum values, required arguments and availability.
func frontendArgs(raw string, cmd command.Command, spec pluginsdk.PageCommandSpec) (map[string]string, error) {
	var values map[string]any
	if len(raw) > 8<<10 || json.Unmarshal([]byte(raw), &values) != nil || values == nil {
		return nil, fmt.Errorf("expected an argument object of at most 8 KiB")
	}
	args := map[string]string{}
	for key, v := range values {
		i := slices.IndexFunc(cmd.Args, func(arg command.ArgSpec) bool { return arg.Name == key })
		if i < 0 || !slices.Contains(spec.Args, key) {
			return nil, fmt.Errorf("%s does not accept %q from pages", cmd.Name, key)
		}
		kind := cmd.Args[i].Type
		switch value := v.(type) {
		case string:
			if kind == command.String || kind == command.Enum {
				args[key] = value
				continue
			}
		case bool:
			if kind == command.Bool {
				args[key] = strconv.FormatBool(value)
				continue
			}
		case float64:
			if kind == command.Int && value > 0 && value == float64(int32(value)) {
				args[key] = strconv.Itoa(int(value))
				continue
			}
		}
		return nil, fmt.Errorf("invalid %s argument %q for %s", kind, key, cmd.Name)
	}
	switch cmd.Name {
	case "thread.pin":
		if args["pinned"] == "" {
			return nil, fmt.Errorf("thread.pin needs a boolean pinned argument")
		}
	case "thread.archive":
		args["archived"] = "true"
	}
	return args, nil
}
