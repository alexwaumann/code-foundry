package command

import (
	"context"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// Claude's permission mode decides what a thread does without the user. A thread that starts
// another one, or changes one, with a looser mode than its own would get past its own: a
// supervised thread could have an auto one do what it would have been asked about. So a
// sandboxed thread's call that ends with a looser mode than the caller's asks, also when the
// looser mode is the default that the call leaves in place. The same mode, or a stricter one,
// asks nothing. A page counts with its thread's mode, and a thread that cannot be read as
// supervised, as a thread that nobody knows counts as sandboxed. A page of no thread has no mode
// to be looser than, and asks nothing for one: no thread is behind it.

// permissionWords are a mode's name in the composer, what it asks the user before (as the
// caller's own), and what it lets run (as the looser one).
var permissionWords = map[v1.PermissionMode]struct{ name, asks, lets string }{
	v1.PermissionMode_PERMISSION_MODE_SUPERVISED:   {name: "Supervised", asks: "edits and commands"},
	v1.PermissionMode_PERMISSION_MODE_ACCEPT_EDITS: {name: "Accept Edits", asks: "commands", lets: "edits run without asking"},
	v1.PermissionMode_PERMISSION_MODE_AUTO:         {name: "Auto", lets: "Claude decides what runs and what asks"},
}

// orAuto is mode, or auto for none: a thread without one runs as auto.
func orAuto(mode v1.PermissionMode) v1.PermissionMode {
	if mode == v1.PermissionMode_PERMISSION_MODE_UNSPECIFIED {
		return v1.PermissionMode_PERMISSION_MODE_AUTO
	}
	return mode
}

// callerMode is the permission mode of the thread that calls: a page's thread for a page.
func callerMode(ctx context.Context, b ThreadBackend, c Context) v1.PermissionMode {
	t, err := b.Get(ctx, c.CallerThreadID, false)
	if err != nil {
		return v1.PermissionMode_PERMISSION_MODE_SUPERVISED
	}
	return orAuto(t.GetPermissionMode())
}

// looserAsk is the question before a call that leaves a thread in mode, nil when mode is not
// looser than the caller's own. what starts the title ("Start a thread"); the call is held whole.
func looserAsk(ctx context.Context, b ThreadBackend, c Context, a Args, mode v1.PermissionMode, command, what, allow string) *request.Ask {
	if c.CallerThreadID == "" {
		return nil // a page of no thread; an agent of none is refused what asks
	}
	own := callerMode(ctx, b, c)
	if orAuto(mode) <= own { // the modes go from the strictest up
		return nil
	}
	in, to := permissionWords[own], permissionWords[orAuto(mode)]
	who := "This thread is in "
	if c.Origin == OriginPage {
		who = "The thread of this page is in "
	}
	call := heldCall(a)
	call["permission"] = threadPermissionName(orAuto(mode))
	return &request.Ask{
		Title: what + " in " + to.name + "?", Summary: what + " in " + to.name,
		Note:  who + in.name + ", which asks before " + in.asks + ". In " + to.name + ", " + to.lets + ".",
		Allow: allow, Deny: denyLabel,
		Call: &request.Call{Command: command, Args: call},
	}
}

// threadPermissionName is mode as thread.new and thread.edit take it.
func threadPermissionName(mode v1.PermissionMode) string {
	for name, m := range threadPermissionModes {
		if m == mode {
			return name
		}
	}
	return ""
}

// newThreadAsk is thread.new's question.
func newThreadAsk(b ThreadBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, c Context, a Args) (*request.Ask, error) {
		return looserAsk(ctx, b, c, a, threadPermissionModes[a.String("permission")], "thread.new", "Start a thread", "Start thread"), nil
	}
}

// editThreadAsk is thread.edit's question, before a call that changes the permission mode. The
// rest of the call waits with it, since a call changes all that it names or nothing.
func editThreadAsk(b ThreadBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, c Context, a Args) (*request.Ask, error) {
		if !a.Has("permission") {
			return nil, nil
		}
		t, err := b.Get(ctx, a.String("thread"), false)
		if err != nil {
			return nil, unworkable("the thread", err)
		}
		mode := threadPermissionModes[a.String("permission")]
		if orAuto(t.GetPermissionMode()) == mode {
			return nil, nil // it changes nothing
		}
		what := "Put this thread"
		if t.GetId() != c.CallerThreadID {
			what = "Put the thread " + threadNameOrID(t)
		}
		ask := looserAsk(ctx, b, c, a, mode, "thread.edit", what, "Change permissions")
		if ask == nil {
			return nil, nil
		}
		ask.Call.Args["thread"] = t.GetId()
		var rest []string
		for _, name := range []string{"model", "effort", "budget", "add-label", "remove-label", "workspace"} {
			if a.Given(name) {
				rest = append(rest, name)
			}
		}
		if len(rest) > 0 {
			ask.Note += " The same call also changes its " + strings.Join(rest, ", ") + "."
		}
		return ask, nil
	}
}
