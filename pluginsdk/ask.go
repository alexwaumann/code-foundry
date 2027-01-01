package pluginsdk

import (
	"context"
	"encoding/json"
	"strconv"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Ask asks the user a question in the app's own dialog (dialog.show), as a page's ask does, with
// the same options and the same result: resolved with the button that the user pressed, or
// cancelled with how they closed the dialog, which is no error. It waits as long as the user
// takes: with no window open, for one, and behind another dialog until that one closes.
//
// A backend asks while one of its commands runs for the user, or by itself, but not within a minute
// after the user closed its last question unless they run one of its commands meanwhile. What kept
// the question from the user is an error with a code (pageapi.CodeOf): too-many while another of
// the plugin's questions is open, unavailable within that minute, invalid for options it cannot
// show. A ctx that ends takes the question back, and Ask returns its error.
//
// A button grants nothing: an action run after it asks what it asks. It is a function over h, as
// Read and Watch are, since a method of Host is one call of the protocol, and this is an action's.
func Ask(ctx context.Context, h *Host, q pageapi.DialogShowArgs) (pageapi.QuestionResult, error) {
	args, err := questionArgs(q)
	if err != nil {
		return pageapi.QuestionResult{}, err
	}
	res, err := h.Invoke(ctx, InvokeParams{Command: pageapi.DialogShow.Name, Args: args})
	if err != nil {
		if ctx.Err() != nil {
			return pageapi.QuestionResult{}, ctx.Err()
		}
		return pageapi.QuestionResult{}, dataError(err)
	}
	var out pageapi.QuestionResult
	if err := json.Unmarshal(res.JSON, &out); err != nil {
		return out, pageapi.Errorf(pageapi.Failed, "%s: %w", pageapi.DialogShow.Name, err)
	}
	return out, nil
}

// questionArgs are a question's options as dialog.show takes them from a backend: one argument
// for each member of the notice, the buttons in JSON.
func questionArgs(q pageapi.DialogShowArgs) (map[string]string, error) {
	buttons, err := json.Marshal(q.Buttons)
	if err != nil {
		return nil, pageapi.Errorf(pageapi.Invalid, "%s's buttons: %w", pageapi.DialogShow.Name, err)
	}
	args := map[string]string{"title": q.Title, "buttons": string(buttons)}
	set := func(name, v string) {
		if v != "" {
			args[name] = v
		}
	}
	set("subtitle", q.Subtitle)
	set("text", q.Text)
	set("cancel-label", q.CancelLabel)
	set("position", string(q.Position))
	if q.Notice != nil {
		args["notice-tone"], args["notice-text"] = string(q.Notice.Tone), q.Notice.Text
	}
	if q.DismissOnOutsideClick != nil {
		args["dismiss-on-outside-click"] = strconv.FormatBool(*q.DismissOnOutsideClick)
	}
	if q.DismissOnEscape != nil {
		args["dismiss-on-escape"] = strconv.FormatBool(*q.DismissOnEscape)
	}
	return args, nil
}
