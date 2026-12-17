package plugin

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"regexp"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// CompanionRequest has a daemon-derived link and owner. The plugin supplies
// only the task key and operation, never the terminal, placement or cwd.
type CompanionRequest struct {
	Label, Instance, Link, ThreadID string
	Op                              pluginsdk.CompanionOp
}

type CompanionHost interface {
	Companion(context.Context, CompanionRequest) (pageapi.CompanionState, error)
}

func init() {
	hostMethods[pluginsdk.MethodSurfaceCompanion] = (*actor).surfaceCompanion
}

// isCompanion says whether a page operation is one of the companion's, which the store answers
// for the plugin whose page calls.
func isCompanion(operation string) bool {
	_, ok := pluginsdk.CompanionOperation(operation)
	return ok
}

var taskKey = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)

func (a *actor) surfaceCompanion(ctx context.Context, raw json.RawMessage) (any, error) {
	p, err := decodeParams[pluginsdk.CompanionParams](pluginsdk.MethodSurfaceCompanion, raw)
	if err != nil {
		return nil, err
	}
	in, err := a.m.surf.instanceFor(a, p.Instance)
	if err != nil {
		return nil, err
	}
	return a.companion(ctx, in, p.Op, p.Task)
}

func (a *actor) companion(ctx context.Context, in *instance, op pluginsdk.CompanionOp, task string) (pageapi.CompanionState, error) {
	var zero pageapi.CompanionState
	if !op.Valid() {
		return zero, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "unknown companion operation %q", op)
	}
	if !taskKey.MatchString(task) {
		return zero, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "task must start with a letter or digit and contain 1–64 ASCII letters, digits, dots, underscores or hyphens")
	}
	m := a.m
	m.mu.Lock()
	e := m.entries[a.name]
	if m.closed || e == nil || e.actor != a || e.state != StateRunning || m.opts.Companions == nil {
		m.mu.Unlock()
		return zero, pluginsdk.NewError(pluginsdk.CodeUnavailable, "companion tabs are unavailable")
	}
	origin, label := e.row.Origin, e.manifest.DisplayNameOr()
	m.mu.Unlock()
	in.mu.Lock()
	thread := in.pctx.ThreadID
	live := len(in.watchers) > 0 && (in.state.Phase == PhaseLive || (op == pluginsdk.CompanionStatus && in.openingConn != nil))
	in.mu.Unlock()
	if !live {
		return zero, pluginsdk.NewError(pluginsdk.CodeUnavailable, "the surface is no longer live")
	}
	// Origin scopes the link to this installation. Actor sessions intentionally
	// do not enter the key, so a replacement process can reconnect.
	b, _ := json.Marshal([3]string{origin, in.key, task})
	link := fmt.Sprintf("%x", sha256.Sum256(b))
	state, err := m.opts.Companions.Companion(ctx, CompanionRequest{Label: label, Instance: in.key, Link: link, ThreadID: thread, Op: op})
	if err != nil {
		return zero, pluginsdk.NewError(pluginsdk.CodeUnavailable, "%v", err)
	}
	return state, nil
}

func (a *actor) pageCompanion(ctx context.Context, in *instance, req FrontendCall, op pluginsdk.CompanionOp) (FrontendResult, error) {
	var args map[string]string
	if len(req.ArgsJSON) > 8<<10 || json.Unmarshal([]byte(req.ArgsJSON), &args) != nil || len(args) != 1 || args["task"] == "" {
		return FrontendResult{}, fmt.Errorf("%w: expected only a task key", ErrInvalidArgument)
	}
	fields, err := selectionOf(a.m.operations[req.Command], req.Select)
	if err != nil {
		return FrontendResult{}, err
	}
	state, err := a.companion(ctx, in, op, args["task"])
	if err != nil {
		if pluginsdk.ErrorCode(err) == pluginsdk.CodeInvalidParams {
			return FrontendResult{}, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
		}
		return FrontendResult{}, fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
	}
	var result FrontendResult
	if req.ReadOnly {
		raw, err := json.Marshal(state)
		got := fields.of(resourceResult(raw, err))
		result.JSON, err = got.Data, got.Err
		return result, err
	}
	return result, nil
}
