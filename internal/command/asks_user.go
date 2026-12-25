package command

import (
	"cmp"
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// What speaks for the user (Command.SpeaksForUser): deleting a project, taking it out of a
// workspace, removing a thread that the caller did not start, uninstalling a plugin, restarting
// or stopping the app. A thread's or a page's call of it asks the user in every thread, sandboxed
// or not, with the words that the user's own call is asked in. A thread's is a request on its
// card, a page's the app's dialog, and neither the caller's --yes nor its yes up front answers it.
// The user's own clicks and terminal, and an installed plugin, get the command's question as
// they always did. So one deed is asked once: a yes on the card carries the call out as the
// user allowed it, which the command does not ask again.
//
// None of them can be allowed for the rest of a thread: each deletes or stops something, and
// a thread that does it twice is asked twice.

// question is c's own question for the call (Confirm), as the user is asked it.
func (c *Command) question(ctx context.Context, eff Context, args Args) *ConfirmError {
	msg := renderConfirm(c.Confirm, c.Args, args)
	if c.DynamicConfirm != nil {
		if m := c.DynamicConfirm(ctx, eff, args); m != "" {
			msg = m
		}
	}
	ce := &ConfirmError{Command: c.Name, Title: c.titleFor(args), Message: msg, Label: c.ConfirmLabel, Tone: c.ConfirmTone}
	if c.DynamicConfirmLabel != nil {
		if l := c.DynamicConfirmLabel(ctx, eff, args); l != "" {
			ce.Label = l
		}
	}
	if c.BindConfirm != "" {
		bind := ConfirmDigest(msg)
		if c.ConfirmBind != nil {
			bind = c.ConfirmBind(ctx, eff, args, msg)
		}
		ce.Bind = map[string]string{c.BindConfirm: bind}
	}
	return ce
}

// userAsk is the Asks of c, which speaks for the user: its own question, and the whole call.
func userAsk(c Command) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, uctx Context, a Args) (*request.Ask, error) {
		if c.ConfirmIf != nil && !c.ConfirmIf(ctx, uctx, a) || c.CallersOwn != nil && c.CallersOwn(ctx, uctx, a) {
			return nil, nil
		}
		ce := c.question(ctx, uctx, a)
		title, note := splitQuestion(ce.Message)
		if c.CardQuestion != nil {
			if t, n := c.CardQuestion(ctx, uctx, a); t != "" {
				title, note = t, n
			}
		}
		call := heldCall(a)
		for k, v := range ce.Bind {
			call[k] = v // sealed when it is carried out (sealCall)
		}
		return &request.Ask{
			Title: title, Summary: strings.TrimSuffix(title, "?"), Note: note,
			Allow: cmp.Or(ce.Label, "Allow"), Deny: denyLabel, Danger: ce.Tone == "",
			Call: &request.Call{Command: c.Name, Args: call},
		}, nil
	}
}

// errAskedAgain is what a Run answers when what the yes was given for has changed since the
// question, so that the yes does not cover it (app.restart: unsaved text of a file that the
// question did not name). Nothing was done, and the user is asked again (Registry.askAgain).
var errAskedAgain = errors.New("what you were asked about has changed since; asked again")

// askAgain is the question of a call whose yes came too late (errAskedAgain), with the words
// of now: a thread's request is put again on its card (request.AskAgain), and its thread is not
// told; the user's own dialog, or a page's, asks again.
func (r *Registry) askAgain(ctx context.Context, c Command, eff Context, args Args, o invokeOptions) error {
	if o.allowed && c.Asks != nil {
		a, err := c.Asks(ctx, eff, args)
		if err != nil {
			return err
		}
		if a != nil {
			return &request.AskAgain{Ask: *a}
		}
	}
	return c.question(ctx, eff, args)
}

// splitQuestion is a question's first sentence, which the card has for its title, and the rest.
func splitQuestion(msg string) (title, rest string) {
	if i := strings.Index(msg, "? "); i >= 0 {
		return msg[:i+1], strings.TrimSpace(msg[i+2:])
	}
	return msg, ""
}

// heldCall is the call that a yes carries out, as the caller made it: each argument it gave, an
// empty one too, and what it is about from its context, except its own thread, which the queue's
// call has too. A default is left to the command, the same then as now.
func heldCall(a Args) map[string]string {
	out := map[string]string{}
	for _, s := range a.specs {
		if s.Name == reasonArg.Name || s.Internal != Public {
			continue
		}
		if a.Blank(s.Name) {
			out[s.Name] = ""
			continue
		}
		if !a.Has(s.Name) || !a.Given(s.Name) && (s.Context == NoContext || s.Context == ContextThread) {
			continue
		}
		switch v := a.vals[s.Name].(type) {
		case string:
			out[s.Name] = v
		case bool:
			out[s.Name] = strconv.FormatBool(v)
		case int:
			out[s.Name] = strconv.Itoa(v)
		}
	}
	return out
}
