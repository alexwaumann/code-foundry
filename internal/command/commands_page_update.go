package command

import (
	"context"
	"errors"

	"connectrpc.com/connect"
)

// pageUpdateCommand is the user's answer to the app's note that a page needs an update.
func pageUpdateCommand(b PageBackend, path ArgSpec) Command {
	return Command{
		Name: "page.update.dismiss", Title: "Keep Page as It Is", Category: pageCategory,
		Description: "Say that a trusted HTML file works although it was written for an earlier version of Code Foundry's page bridge. The app then no longer says that the page needs an update, and lets it run actions and commands that change something. Kept with the file's path. Only for the app or a CLI outside a thread.",
		NoPalette:   true, NoKeybinding: true, NoIndex: true,
		Args: []ArgSpec{path}, JSON: NoJSON,
		Run: func(ctx context.Context, caller Context, args Args) (Result, error) {
			if !byUser(caller) {
				return Result{}, connect.NewError(connect.CodePermissionDenied, errors.New("only the user can keep a page as it is"))
			}
			if b == nil {
				return Result{}, errNoPages
			}
			a, err := b.DismissUpdate(ctx, args.Path("path"))
			if err != nil {
				return Result{}, pageErr(err)
			}
			return Result{Message: pageMessage(a)}, nil
		},
	}
}
