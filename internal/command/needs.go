package command

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// needs is cmds, for a registry whose daemon may lack what they work with. Without a backend
// (a nil interface) they are still listed, for the tools that only read the registry, and fail
// with Unimplemented when they run.
func needs(backend any, cmds ...Command) []Command {
	if backend != nil {
		return cmds
	}
	for i := range cmds {
		c := &cmds[i]
		err := connect.NewError(connect.CodeUnimplemented, errNoBackend(c.Name))
		c.Run = func(context.Context, Context, Args) (Result, error) { return Result{}, err }
		c.withoutState()
	}
	return cmds
}

// withoutState replaces the hooks that read what the command works with by ones that say nothing.
// They stay set, because cmd/mockgen writes down which ones a command has.
func (c *Command) withoutState() {
	text := func(context.Context, Context, Args) string { return "" }
	if c.DynamicTitle != nil {
		c.DynamicTitle = func(Context) string { return "" }
	}
	if c.DynamicConfirm != nil {
		c.DynamicConfirm = func(context.Context, Context, Args) (string, string) { return "", "" }
	}
	if c.DynamicConfirmLabel != nil {
		c.DynamicConfirmLabel = text
	}
	if c.ConsentParts != nil {
		c.ConsentParts = func(context.Context, Context, Args, string) *v1.PluginConsent { return nil }
	}
	if c.ConfirmIf != nil {
		c.ConfirmIf = func(context.Context, Context, Args) bool { return false }
	}
	if c.ConfirmBind != nil {
		c.ConfirmBind = func(context.Context, Context, Args, string) string { return "" }
	}
	if c.CallDetail != nil {
		c.CallDetail = func(context.Context, Context, Args) (string, error) { return "", nil }
	}
}

// errNoBackend is a command that this registry has nothing to run with.
type errNoBackend string

func (e errNoBackend) Error() string { return string(e) + " needs what this daemon does not have" }
