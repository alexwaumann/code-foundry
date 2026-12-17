package plugin

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// The plugin → host surface methods are entries in host.go's registries, added from
// here so this feature is its own file.
func init() {
	hostMethods[pluginsdk.MethodViewUpdate] = (*actor).viewUpdate
	hostNotifications[pluginsdk.MethodViewUpdate] = func(a *actor, p json.RawMessage) { _, _ = a.viewUpdate(context.Background(), p) }
	hostNotifications[pluginsdk.MethodViewToast] = (*actor).viewToast
	hostNotifications[pluginsdk.MethodContextSet] = (*actor).contextSet
	hostCapabilities = append(hostCapabilities, surfaceCapabilities...)
}

// surfaceCapabilities are announced in initialize.
var surfaceCapabilities = []string{
	"surfaces", pluginsdk.PageCapability, pluginsdk.PageRequestCapability, "context", "invoke.ask", "invoke.yes",
}

// viewUpdate serves view/update: validate, number and install a page.
func (a *actor) viewUpdate(_ context.Context, params json.RawMessage) (any, error) {
	var p pluginsdk.ViewUpdateParams
	if err := json.Unmarshal(params, &p); err != nil {
		a.hostLog("bad view/update: %v", err)
		return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "view/update: %v", err)
	}
	in, err := a.m.surf.instanceFor(a, p.Instance)
	if err != nil {
		a.hostLog("refused view/update: %v", err)
		return nil, err
	}
	page, canon, err := decodePage(p)
	if err != nil {
		pl, _ := a.m.Snapshot().Plugin(a.name)
		in.reject(pl.DisplayName(), err.Error())
		a.hostLog("page for %s rejected: %v", p.Instance, err)
		a.m.surf.setIssue(a.name, in.surfaceID, "its last page was rejected: "+err.Error())
		return nil, pluginsdk.NewError(pluginsdk.CodeInvalidParams, "page rejected: %v", err)
	}
	ver, flood := in.accept(page, canon, a.m.opts.Now(), a)
	a.m.surf.setIssue(a.name, in.surfaceID, "")
	switch flood {
	case floodStarted:
		a.hostLog("%s sends more than %d views a second: showing at most one a second", p.Instance, floodRate)
		a.m.surf.setIssue(a.name, in.surfaceID+" flood", fmt.Sprintf("more than %d views a second for %ds; shown at most one a second", floodRate, floodSeconds))
		in.mu.Lock()
		a.m.surf.liftFloodLocked(in)
		in.mu.Unlock()
	case floodEnded:
		a.hostLog("%s is back under %d views a second: showing every view", p.Instance, floodRate)
		a.m.surf.setIssue(a.name, in.surfaceID+" flood", "")
	}
	return pluginsdk.ViewUpdateResult{Version: ver}, nil
}

// staleVersionError is an act on a version that is no longer the current one: the page
// changed under the user's click. It is a failed precondition with words the GUI's toast can show.
type staleVersionError struct{}

func (e staleVersionError) Error() string {
	return "the page changed before this action reached it; try again"
}

func (e staleVersionError) Is(target error) bool { return target == ErrFailedPrecondition }

// lockOpen waits for the executable to finish surface/open. On success
// the caller holds in.mu and can inspect the current revision.
func (in *instance) lockOpen(ctx context.Context, conn *pluginsdk.Conn) error {
	in.mu.Lock()
	if in.openingConn == conn {
		// The plugin shows its first view before it answers surface/open, and takes no act
		// until it has: one on that view waits for the answer.
		opened := in.opened
		in.mu.Unlock()
		select {
		case <-opened:
		case <-ctx.Done():
			return ctx.Err()
		}
		in.mu.Lock()
	}
	if in.openConn != conn {
		in.mu.Unlock()
		return fmt.Errorf("%w: %s is not open (watch it first)", ErrFailedPrecondition, in.key)
	}
	return nil
}

// Act implements Surfaces.
func (m *Manager) Act(ctx context.Context, req ActRequest) (uint64, error) {
	key := req.Instance
	if key == "" {
		in, err := m.surf.resolve(req.Ref, false)
		if err != nil {
			return 0, err
		}
		key = in.key
	}
	in := m.surf.lookup(key)
	if in == nil {
		return 0, fmt.Errorf("%w: no surface instance %q (watch it first)", ErrNotFound, key)
	}
	if pkg := m.frontend(in.plugin); pkg != nil {
		return m.actFrontend(ctx, in, pkg, req)
	}
	conn := m.conn(in.plugin)
	if conn == nil {
		_, why := m.whyDown(in.plugin)
		return 0, fmt.Errorf("%w: %s", ErrFailedPrecondition, why)
	}
	if err := in.lockOpen(ctx, conn); err != nil {
		return 0, err
	}
	ver := req.Version
	if ver == 0 {
		ver = in.version
	}
	cur := in.version
	var action string
	var err error
	if ver == cur {
		action, err = in.actionLocked(req)
	}
	in.mu.Unlock()
	if ver != cur {
		m.surfLog(in.plugin, "act on version %d of %s refused: gone (the current one is %d)", ver, key, cur)
		return 0, staleVersionError{}
	}
	if err != nil {
		return 0, err
	}
	viewer := req.Context
	if viewer == (command.Context{}) && req.Instance == "" {
		viewer = req.Ref.Context
	}
	act := pluginsdk.SurfaceAct{Instance: key, Version: ver, Action: action, Key: action, Context: UiContextOf(viewer)}
	m.surfLog(in.plugin, "%s on %s (version %d)", action, key, ver)
	timeout := m.opts.ActTimeout
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if err := conn.Call(cctx, pluginsdk.MethodSurfaceAct, act, nil); err != nil {
		var perr *pluginsdk.Error
		switch {
		case errors.As(err, &perr):
			return ver, fmt.Errorf("%w: %s", ErrPluginRefused, perr.Message)
		case errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil:
			return ver, causedError{fmt.Sprintf("plugin %s did not answer within %s", in.plugin, timeout), context.DeadlineExceeded}
		case errors.Is(err, pluginsdk.ErrClosed):
			return ver, causedError{fmt.Sprintf("plugin %s stopped while handling the action", in.plugin), ErrUnavailable}
		}
		return ver, fmt.Errorf("plugin %s: %w", in.plugin, err)
	}
	return ver, nil
}

// actionLocked is the key of the action that req names, of those the page has now. in.mu held.
func (in *instance) actionLocked(req ActRequest) (string, error) {
	key := cmp.Or(req.Key, req.Action)
	switch {
	case key == "":
		return "", fmt.Errorf("%w: name the action", ErrInvalidArgument)
	case req.Action != "" && req.Action != key:
		return "", fmt.Errorf("%w: %q and %q are two actions: name one", ErrInvalidArgument, req.Key, req.Action)
	case in.view == nil || !slices.ContainsFunc(in.view.Actions, func(a pluginsdk.PageAction) bool { return a.Key == key }):
		return "", fmt.Errorf("%w: the page has no action %q now", ErrInvalidArgument, key)
	}
	return key, nil
}
