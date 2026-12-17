package command

import (
	"context"
	"errors"

	"connectrpc.com/connect"
)

// byUser: the app, or a CLI that no thread runs.
func byUser(caller Context) bool {
	return caller.FromWindow() || caller.Origin == OriginCLI && caller.CallerThreadID == ""
}

func pageTrustCommand(b PageBackend, path ArgSpec) Command {
	return Command{
		Name: "page.trust.set", Title: "Change Page Trust", Category: pageCategory,
		Description: "Trust an HTML file to use Code Foundry, or stop trusting it, which ends whatever it is doing at once. Trust belongs to the file's path and lasts through every edit until you stop it. Use the trust_revision from page.get --json. Only for the app or a CLI outside a thread.",
		NoPalette:   true, NoKeybinding: true, NoIndex: true,
		Args: []ArgSpec{
			path,
			{Name: "revision", Type: String, Required: true, Description: "Current trust_revision from page.get"},
			{Name: "action", Type: Enum, Enum: []string{"trust", "untrust"}, Required: true, Description: "What to change"},
		},
		Run: func(ctx context.Context, caller Context, args Args) (Result, error) {
			if !byUser(caller) {
				return Result{}, connect.NewError(connect.CodePermissionDenied, errors.New("only the user can change page trust"))
			}
			if b == nil {
				return Result{}, errNoPages
			}
			a, err := b.SetTrust(ctx, args.Path("path"), args.String("revision"), args.String("action"))
			if err != nil {
				return Result{}, pageErr(err)
			}
			return Result{Message: pageMessage(a), JSON: pageView(a)}, nil
		},
	}
}
