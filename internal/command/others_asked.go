package command

import "context"

// othersAsked is the ConfirmIf of a command whose question goes for the user's own call (the
// window's controls, or a CLI that no thread runs): what it does is taken back as easily as it is
// done, and the app says what happened, with the way back where one is needed. A page's, a
// plugin's or a thread's call is still asked: that question is the only one its user sees. when,
// if not nil, narrows the calls that ask.
func othersAsked(when func(ctx context.Context, c Context, a Args) bool) func(ctx context.Context, c Context, a Args) bool {
	return func(ctx context.Context, c Context, a Args) bool {
		return !c.ByUser() && (when == nil || when(ctx, c, a))
	}
}
