package plugin

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"regexp"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A plugin page's own shell, its companion: terminal.new and terminal.list with a key, which the
// store answers for the page that calls, before any provider. A companion is an ordinary user
// shell whose tab is linked to the page's surface instance and the key. The page gives only the
// key, never the terminal, its place or its folder, and gets the terminal as terminal.list has it.

// CompanionRequest has a daemon-derived link and owner. The plugin supplies only the key and
// whether to open, never the terminal, placement or cwd.
type CompanionRequest struct {
	Label, Instance, Link, ThreadID string
	// Open starts the shell when there is none, and focuses it; without it the request only
	// says which terminal is the companion, if any.
	Open bool
}

// CompanionHost finds and opens companions. It returns the companion's terminal id, "" when
// there is none (only without Open).
type CompanionHost interface {
	Companion(context.Context, CompanionRequest) (string, error)
}

// companionCall is whether req is a page's terminal.new or terminal.list by key, and the key.
func companionCall(req FrontendCall) (key string, open, ok bool) {
	if req.Command != pageapi.TerminalNew.Name && req.Command != pageapi.TerminalList.Name {
		return "", false, false
	}
	var args struct {
		Key string `json:"key"`
	}
	if json.Unmarshal([]byte(req.ArgsJSON), &args) != nil || args.Key == "" {
		return "", false, false
	}
	return args.Key, req.Command == pageapi.TerminalNew.Name, true
}

var companionKey = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)

func (a *actor) companion(ctx context.Context, in *instance, open bool, key string) (string, error) {
	if !companionKey.MatchString(key) {
		return "", pluginsdk.NewError(pluginsdk.CodeInvalidParams, "key must start with a letter or digit and contain 1–64 ASCII letters, digits, dots, underscores or hyphens")
	}
	m := a.m
	m.mu.Lock()
	e := m.entries[a.name]
	if m.closed || e == nil || e.actor != a || e.state != StateRunning || m.opts.Companions == nil {
		m.mu.Unlock()
		return "", pluginsdk.NewError(pluginsdk.CodeUnavailable, "a page's own terminals are unavailable")
	}
	origin, label := e.row.Origin, displayName(e.manifest)
	m.mu.Unlock()
	in.mu.Lock()
	thread := in.pctx.ThreadID
	live := len(in.watchers) > 0 && (in.state.Phase == PhaseLive || (!open && in.openingConn != nil))
	in.mu.Unlock()
	if !live {
		return "", pluginsdk.NewError(pluginsdk.CodeUnavailable, "the surface is no longer live")
	}
	// Origin scopes the link to this installation. Actor sessions intentionally
	// do not enter the key, so a replacement process can reconnect.
	b, _ := json.Marshal([3]string{origin, in.key, key})
	link := fmt.Sprintf("%x", sha256.Sum256(b))
	id, err := m.opts.Companions.Companion(ctx, CompanionRequest{Label: label, Instance: in.key, Link: link, ThreadID: thread, Open: open})
	if err != nil {
		return "", pluginsdk.NewError(pluginsdk.CodeUnavailable, "%v", err)
	}
	return id, nil
}

// pageCompanion answers a page's terminal.new or terminal.list by key: the companion's
// terminal, as terminal.list has it.
func (a *actor) pageCompanion(ctx context.Context, in *instance, req FrontendCall, key string, open bool) (FrontendResult, error) {
	var args map[string]any
	if len(req.ArgsJSON) > 8<<10 || json.Unmarshal([]byte(req.ArgsJSON), &args) != nil || len(args) != 1 {
		return FrontendResult{}, fmt.Errorf("%w: with key, nothing else is given", ErrInvalidArgument)
	}
	if open == req.ReadOnly {
		return FrontendResult{}, fmt.Errorf("%w: %s is an action, terminal.list a read", ErrInvalidArgument, pageapi.TerminalNew.Name)
	}
	fields, err := selectionOf(a.m.operations[req.Command], req.Select)
	if err != nil {
		return FrontendResult{}, err
	}
	id, err := a.companion(ctx, in, open, key)
	if err != nil {
		if pluginsdk.ErrorCode(err) == pluginsdk.CodeInvalidParams {
			return FrontendResult{}, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
		}
		return FrontendResult{}, backendError(err)
	}
	list := pageapi.TerminalListResult{Items: []pageapi.Terminal{}}
	if id != "" {
		// The terminal as everybody reads it: the page names one that it may read.
		raw, _ := json.Marshal(pageapi.TerminalListArgs{Terminal: id})
		got := a.m.readResource(ctx, pageapi.TerminalList.Name, pageCall{args: string(raw), plugin: in.plugin, thread: in.pctx.ThreadID})
		if got.Err != nil {
			return FrontendResult{}, got.Err
		}
		if err := json.Unmarshal(got.Data, &list); err != nil {
			return FrontendResult{}, fmt.Errorf("read terminal %s: %w", id, err)
		}
	}
	if req.ReadOnly {
		raw, err := json.Marshal(list)
		got := fields.of(resourceResult(raw, err))
		return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: got.Data}}, got.Err
	}
	if len(list.Items) == 0 {
		return FrontendResult{}, refuse.Gone("%w: terminal %s is gone", ErrFailedPrecondition, id)
	}
	raw, err := json.Marshal(list.Items[0])
	if err != nil {
		return FrontendResult{}, err
	}
	return FrontendResult{CommandResult: pluginsdk.CommandResult{Message: "opened terminal " + id, JSON: raw}}, nil
}
