package command

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// picker.show is a plugin's pick: a title and the rows it offers, which the window shows in its
// palette as Go to Thread and Go to Pull Request show theirs (docs/PLUGIN-VIEWS.md, section 7, "A
// pick"). The answer is a dialog's result: the id of the row that the user picked, or how they
// closed the palette.
// Unlike a question it answers the user, so it never comes up by itself and never waits: a page
// asks after its click, a backend while one of its commands runs for the user, and a window that
// is not there, or has the palette or a dialog open, refuses it at once. A pick grants nothing.

// ViewPickerShow is the ShowView that shows a pick in the "window": its "id", "title",
// "placeholder" and "items" (JSON, as picker.show takes them). ViewDialogClose takes it back.
const ViewPickerShow = "picker.show"

// The longest title and placeholder of a pick, and of a row's id, name, detail, group and reason,
// in characters, and its most rows: a few hundred, which the palette draws as it draws every
// thread. A search of the plugin's own, and pages of rows, may come later.
const (
	maxPickerTitle  = 80
	maxPickerID     = 128
	maxPickerName   = 120
	maxPickerDetail = 120
	maxPickerGroup  = 60
	maxPickerReason = 80
	maxPickerItems  = 500
)

// pickerIcon is a lucide icon's kebab name, as a command's icon is.
var pickerIcon = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)

// pickerArgs are the title, placeholder and rows of a pick as picker.show gives them, each checked
// as the user is to read it.
func pickerArgs(a Args) (map[string]string, []pageapi.PickerItem, error) {
	title, placeholder := strings.TrimSpace(a.String("title")), strings.TrimSpace(a.String("placeholder"))
	if err := errorsOf(
		line("title", "a pick's title", title, maxPickerTitle, true),
		line("placeholder", "the placeholder", placeholder, maxPickerTitle, false),
	); err != nil {
		return nil, nil, err
	}
	var items []pageapi.PickerItem
	dec := json.NewDecoder(strings.NewReader(a.String("items")))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&items); err != nil {
		return nil, nil, InvalidArg("items", "a JSON list of {id, name, icon, detail, group, disabled}: %v", err)
	}
	if dec.More() {
		return nil, nil, InvalidArg("items", "one JSON list of {id, name, icon, detail, group, disabled}, with nothing after it")
	}
	switch {
	case len(items) == 0:
		return nil, nil, InvalidArg("items", "a pick has at least one row")
	case len(items) > maxPickerItems:
		return nil, nil, InvalidArg("items", "a pick has at most %d rows, and this one has %d: offer fewer, the ones the user is likeliest to want", maxPickerItems, len(items))
	}
	seen := make(map[string]bool, len(items))
	for i, it := range items {
		it.Name, it.Detail, it.Group, it.Disabled = strings.TrimSpace(it.Name), strings.TrimSpace(it.Detail), strings.TrimSpace(it.Group), strings.TrimSpace(it.Disabled)
		items[i] = it
		switch {
		case it.ID == "" || utf8.RuneCountInString(it.ID) > maxPickerID:
			return nil, nil, InvalidArg("items", "row %d's id has 1 to %d characters", i+1, maxPickerID)
		case seen[it.ID]:
			return nil, nil, InvalidArg("items", "two rows have the id %q", it.ID)
		case it.Icon != "" && !pickerIcon.MatchString(it.Icon):
			return nil, nil, InvalidArg("items", "row %q's icon is a lucide icon's kebab name, such as git-branch", it.ID)
		}
		if err := errorsOf(
			shown("items", it.ID),
			line("items", "its name", it.Name, maxPickerName, true),
			line("items", "its detail", it.Detail, maxPickerDetail, false),
			line("items", "its group", it.Group, maxPickerGroup, false),
			line("items", "why it is disabled", it.Disabled, maxPickerReason, false),
		); err != nil {
			return nil, nil, fmt.Errorf("row %q: %w", it.ID, err)
		}
		seen[it.ID] = true
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return nil, nil, fmt.Errorf("encode items: %w", err)
	}
	return map[string]string{"title": title, "placeholder": placeholder, "items": string(encoded)}, items, nil
}

// line checks one line of text that the user reads, what the message calls it: there if
// required, of at most max characters, and with nothing they would not see.
func line(arg, what, v string, maxLen int, required bool) error {
	switch {
	case v == "" && required:
		return InvalidArg(arg, "%s is needed", what)
	case strings.ContainsAny(v, "\n\r"):
		return InvalidArg(arg, "%s is one line", what)
	case utf8.RuneCountInString(v) > maxLen:
		return InvalidArg(arg, "%s has at most %d characters", what, maxLen)
	}
	return shown(arg, v)
}

// errorsOf is the first of errs that is not nil.
func errorsOf(errs ...error) error {
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

// mayShowPicker refuses a pick that does not answer the user: a page's that came without their
// click, and a backend's that no command of its runs for the user now.
func mayShowPicker(uctx Context, caller DialogCaller) error {
	switch {
	case uctx.Agent || uctx.Origin != OriginPlugin:
		return Failed(pageapi.Errorf(pageapi.Unavailable,
			"picker.show is a plugin's pick: its backend and its own pages show it. A thread asks the user in its conversation"))
	case caller.Backend && caller.ForUser == nil:
		return Failed(pageapi.Errorf(pageapi.Gesture,
			"a pick answers the user, so a backend shows one only while one of its commands runs for the user: show it from that command"))
	case !caller.Backend && !uctx.AfterClick:
		return Failed(pageapi.Errorf(pageapi.Gesture,
			"picker.show opens the palette, which a page does only from the user's click or key press: start it in the handler, before slow awaits"))
	}
	return nil
}

// RegisterPickerShow registers picker.show, a plugin's pick, which the window in front shows in
// its palette (AppDialogs.Waits, as the pickers of thread.goto and pr.goto).
func RegisterPickerShow(r *Registry) error {
	return r.Register(Command{
		Name:         "picker.show",
		Page:         &PageAction{WaitsForUser: true, PluginsOnly: true, Sends: pageapi.SentArgs},
		JSON:         reflect.TypeFor[pageapi.PickerResult](),
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Title:        "Have the User Pick",
		Description: fmt.Sprintf("Have the user pick one of the rows given in the app's palette, as Go to Thread and Go to Pull Request list theirs: a title, a placeholder for the search, "+
			"and up to %d rows, each with an id, a name and, if given, an icon, muted text, a group and why it cannot be picked now. It is resolved with the row picked, or cancelled with how the user "+
			"closed the palette, which is no error. It answers the user: a plugin's page calls it from the user's click, and its backend while one of its commands runs for the user, which it closes with. "+
			"With no window open, or the palette or a dialog open already, it is refused at once, and nothing waits. A pick grants nothing: an action run after it asks what it asks.", maxPickerItems),
		Category: "Plugins",
		Args: []ArgSpec{
			{Name: "title", Type: String, Required: true, Description: fmt.Sprintf("What is picked, as the palette's chip says it: one line of at most %d characters", maxPickerTitle)},
			{Name: "placeholder", Type: String, Description: fmt.Sprintf("What the search field says while it is empty, at most %d characters", maxPickerTitle)},
			{Name: "items", Type: Object, Shape: reflect.TypeFor[[]pageapi.PickerItem](), Required: true, Description: fmt.Sprintf(`1 to %d rows, in order: [{"id":"main","name":"main","icon":"git-branch","detail":"2 days ago","group":"Local"}]; "disabled": "why" greys a row that cannot be picked now`, maxPickerItems)},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			caller := dialogCallerOf(ctx)
			if err := mayShowPicker(uctx, caller); err != nil {
				return Result{}, err
			}
			params, items, err := pickerArgs(a)
			if err != nil {
				return Result{}, err
			}
			if caller.Backend {
				// The command it answers for the user ends: so does the pick.
				var stop context.CancelFunc
				ctx, stop = context.WithCancel(ctx)
				defer stop()
				go func() {
					select {
					case <-caller.ForUser:
						stop()
					case <-ctx.Done():
					}
				}()
			}
			name := cmp.Or(caller.Name, "the plugin")
			params["caller"] = name
			pick := Command{Name: "picker.show", Dialog: &AppDialog{
				View: ViewPickerShow, Name: fmt.Sprintf("%s's pick %q", name, params["title"]), Pick: true,
				Params: func(context.Context, Context, Args) (map[string]string, error) { return params, nil },
				Resolve: func(_ context.Context, _ map[string]string, value string) (Result, error) {
					for _, it := range items {
						switch {
						case it.ID != value:
						case it.Disabled != "":
							return Result{}, InvalidArg("value", "row %q cannot be picked now: %s", value, it.Disabled)
						default:
							return Result{Message: "the user picked " + it.Name, JSON: pageapi.PickerResult{Status: pageapi.DialogResolved, Data: &pageapi.PickerChoice{Item: it.ID}}}, nil
						}
					}
					return Result{}, InvalidArg("value", "the pick has no row %q", value)
				},
				Closed: func(reason pageapi.DialogCancelReason) Result {
					return Result{Message: fmt.Sprintf("the user closed the pick (%s)", reason), JSON: pageapi.PickerResult{Status: pageapi.DialogCancelled, Reason: reason}}
				},
			}}
			return r.waitDialog(ctx, pick, uctx, params)
		},
	})
}
