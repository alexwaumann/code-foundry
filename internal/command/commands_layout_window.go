package command

import (
	"context"
	"errors"
	"reflect"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// windowCommand is layout.window: the whole layout as the window models it, with what
// layout.get leaves out (drafts, remembered tabs, the recent-thread order, quick terminals, the
// rev). The window reads it after a gap in the layout's events; everybody else reads layout.get.
func (l layout) windowCommand(whole func() *v1.Layout) Command {
	return Command{
		Internal:     ForWindow,
		Name:         "layout.window",
		Title:        "Read the Window's Layout",
		Category:     layoutCategory,
		JSON:         reflect.TypeFor[*v1.Layout](),
		Description:  "The whole layout at its current revision, as the app's window keeps it.",
		ReadOnly:     true,
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Run: func(context.Context, Context, Args) (Result, error) {
			if whole == nil {
				return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("this daemon keeps no layout"))
			}
			return Result{JSON: whole()}, nil
		},
	}
}
