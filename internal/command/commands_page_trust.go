package command

import (
	"context"
	"errors"

	"connectrpc.com/connect"
)

func pageTrustCommand(b PageBackend, path ArgSpec) Command {
	return Command{
		Name: "page.trust.set", Title: "Change Page Trust", Category: pageCategory,
		Description: "Trust an HTML file, return it to the sandbox or answer its separate bridge request. Trust belongs to the file's path and lasts through every edit until you return it to the sandbox. Use the trust_revision from page.get --json. Only for the app or a CLI outside a thread.",
		NoPalette:   true, NoKeybinding: true, NoIndex: true, Page: PageState,
		Args: []ArgSpec{
			path,
			{Name: "revision", Type: String, Required: true, Description: "Current trust_revision from page.get"},
			{Name: "action", Type: Enum, Enum: []string{"trust", "untrust", "allow-bridge", "deny-bridge"}, Required: true, Description: "What to change"},
		},
		Run: func(ctx context.Context, caller Context, args Args) (Result, error) {
			if !caller.FromWindow() && !(caller.Origin == OriginCLI && caller.CallerThreadID == "") {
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
