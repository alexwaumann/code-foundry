package command

import (
	"context"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// threadSnooze is thread.snooze: snooze a thread until a time (unarchived and listed apart
// until the daemon wakes it into needs-attention "snooze ended"; nothing else changes: its
// process, its turn, its terminals and its pin stay as they are), save it for later with save
// (the same with no wake time), or until an event; with snoozed=false end any of these
// (unsnooze). at is parsed here (parseSnoozeUntil, the daemon's local zone) and the API gets an
// absolute time; the GUI computes its presets itself. Given no time, save or event, at's default
// is the user's default snooze (threads.default_snooze, which the daemon passes as at's default,
// Overrides.ArgDefaults), which cmd+shift+s gives. It never asks for confirmation: nothing is
// cut off. Given several threads it acts on each (commands_thread_bulk.go): the sidebar's bulk
// menu and its Snoozed header as a drop target.
func threadSnooze(b ThreadBackend, l layoutstore.Store) Command {
	return Command{
		Name:  "thread.snooze",
		Page:  &PageAction{Changes: []string{"layout.get", "thread.list", "undo.list"}},
		JSON:  reflect.TypeFor[pageapi.ThreadBatch](),
		Title: "Snooze Thread",
		Description: "Snooze a thread until a time: it is listed apart and its tabs close, while Claude, its terminals and its pin " +
			"are left as they are; then it returns needing attention (\"snooze ended\"). With no time, until your default snooze (Settings). " +
			"Or until an event: repo and number with until end it when the pull request's checks finish, it is reviewed, merged, …; " +
			"plugin with arg ends it when a plugin's wake source fires. " +
			"An event that already happened is refused; one that can no longer happen (the pull request closed) ends the snooze too. " +
			"A thread may snooze itself. " +
			"snoozed=false ends it, as do pinning, archiving and the user's message; another thread's message is delivered and leaves it snoozed. " +
			"From a thread, unsnoozing and pinning work only on a thread it created.",
		Category: "Thread",
		Rows: []Row{
			// The user's own put-away key.
			{Args: map[string]string{"snoozed": "true"}, Title: "Snooze to Default", Keybindings: []string{"cmd+shift+s"}, KeybindingsYield: true},
			{Args: map[string]string{"snoozed": "false"}, Title: "Unsnooze Thread", NoKeybinding: true},
		},
		Args: []ArgSpec{
			threadsArg(),
			{Name: "snoozed", Type: Bool, Default: "true", Description: "false: end its snooze or save; it is back in the list with its tabs, and \"snooze ended\" clears from one that already woke"},
			// The forms only here: the guide has no room for them twice.
			{Name: "at", Type: String, Default: SnoozeDefaultFallback, Description: "When the thread wakes: " + SnoozeUntilHelp +
				"; default: your default snooze (the setting threads.default_snooze, save among its values)"},
			{Name: "save", Type: Bool, Description: "Save it for later: it never wakes"},
			wakeRepoArg("snooze until an event on that pull request; number alone is one of the thread's"),
			wakeNumberArg(),
			{Name: "until", Type: Enum, Enum: snoozeConditions, EnumMiss: snoozeUntilMiss, Description: "With repo and number, the event: checks-done (default; whatever the result), " +
				"checks-passed, checks-failed, review, comment, review-requested, head-pushed, merged or closed"},
			{Name: "plugin", Type: String, Description: "Snooze until a plugin's wake source fires: <plugin>/<source>"},
			{Name: "arg", Type: String, Repeatable: true, Description: "With plugin, a source arg as name=value; " +
				"the rest default from the source and this thread (its id, pull request, project)"},
			nextThreadArg,
		},
		When: hasThreadOrCLI,
		Dialog: &AppDialog{
			View: ViewThreadSnooze, Name: "the Snooze dialog", Shows: "thread.list",
			Params: snoozeDialogParams,
		},
		Undo: remindedUndo(b, snoozeUndoPlan(b), snoozeWayBack),
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			now := time.Now()
			switch ctx, back, ok, err := undoingReminded(ctx); {
			case err != nil:
				return Result{}, err
			case ok:
				// The way back of an undo: the store puts back what the part says.
				res, err := b.Snooze(ctx, SnoozeThreadParams{ID: back.Thread, ByThreadID: askingThread(c)})
				if err != nil {
					return Result{}, err
				}
				return Result{Message: snoozedMessage(res.Thread, now), JSON: oneThread(back.Thread)}, nil
			}
			ids, err := targetThreads(c, a)
			if err != nil {
				return Result{}, err
			}
			if !a.Bool("snoozed") {
				return unsnoozeThreads(ctx, b, c, a, ids)
			}
			req, err := snoozeRequest(a, now)
			if err != nil {
				return Result{}, err
			}
			// The thread the window shows next (commands_thread_next.go).
			next := a.String("next")
			b := withNext(b, l, c, next)
			if len(ids) > 1 {
				if next != "" {
					ids = focusedLast(l, ids)
				}
				return snoozeThreads(ctx, b, c, ids, req), nil
			}
			req.ID = ids[0]
			req.ByThreadID = askingThread(c)
			res, err := b.Snooze(ctx, req)
			if err != nil {
				return Result{}, err
			}
			s := res.Thread
			if ev := s.GetSnoozeEvent(); ev != nil {
				return Result{Message: "snoozed thread " + threadLabel(s) + " until " + ev.GetWaitingFor(), JSON: oneThread(s.GetId())}, nil
			}
			if s.GetSavedAt() != nil {
				return Result{Message: "saved thread " + threadLabel(s) + " for later", JSON: oneThread(s.GetId())}, nil
			}
			until := req.Until
			if t := s.GetSnoozedUntil(); t != nil {
				until = t.AsTime()
			}
			return Result{Message: "snoozed thread " + threadLabel(s) + " until " + formatSnoozeTime(until, now, time.Local), JSON: oneThread(s.GetId())}, nil
		},
	}
}

// snoozedMessage says how thread s is snoozed after an undo's way back: until an event or a
// time, saved for later, or not at all.
func snoozedMessage(s *v1.Thread, now time.Time) string {
	switch {
	case s.GetSnoozeEvent() != nil:
		return "snoozed thread " + threadLabel(s) + " until " + s.GetSnoozeEvent().GetWaitingFor()
	case s.GetSavedAt() != nil:
		return "saved thread " + threadLabel(s) + " for later"
	case s.GetSnoozedUntil() != nil:
		return "snoozed thread " + threadLabel(s) + " until " + formatSnoozeTime(s.GetSnoozedUntil().AsTime(), now, time.Local)
	}
	return "unsnoozed thread " + threadLabel(s)
}

// snoozeUntilMiss explains a time given as until, which was the time until 1.0.0 and is the
// event now.
func snoozeUntilMiss(v string) error {
	if _, err := parseSnoozeUntil(v, time.Now(), time.Local); err == nil {
		return InvalidArg("until", "until is the pull request's event (%s); give a time as --at %s", strings.Join(snoozeConditions, ", "), v)
	}
	return nil
}

// unsnoozeThreads is thread.snooze --snoozed=false, which takes nothing of a snooze.
func unsnoozeThreads(ctx context.Context, b ThreadBackend, c Context, a Args, ids []string) (Result, error) {
	for _, name := range []string{"at", "save", "repo", "number", "until", "plugin", "arg"} {
		if a.Given(name) {
			return Result{}, InvalidArg(name, "snoozed=false ends a snooze; it takes no %s", name)
		}
	}
	if len(ids) > 1 {
		return eachThread(ctx, ids, "unsnoozed", func(ctx context.Context, id string) error {
			_, err := unsnooze(ctx, b, c, id)
			return err
		}), nil
	}
	msg, err := unsnooze(ctx, b, c, ids[0])
	if err != nil {
		return Result{}, err
	}
	return Result{Message: msg, JSON: oneThread(ids[0])}, nil
}

// snoozeConditions are thread.snooze's on values: thread.SnoozeConditions in the contract's
// words.
var snoozeConditions = []string{"checks-done", "checks-passed", "checks-failed", "review", "comment", "review-requested", "head-pushed", "merged", "closed"}

// ViewThreadSnooze is the ShowView of thread.snooze with ask: the Snooze dialog (a date and a
// time) for the threads ("thread", comma-separated), on the time that at gives
// ("at", in Unix ms) when the call gives one.
const ViewThreadSnooze = "thread.snooze"

// snoozeDialogParams is what a call with ask gives the Snooze dialog, which asks for a date and a
// time: a call that already says something else (an event, save, unsnooze) has nothing to ask.
func snoozeDialogParams(_ context.Context, c Context, a Args) (map[string]string, error) {
	ids, err := targetThreads(c, a)
	if err != nil {
		return nil, err
	}
	for _, name := range []string{"snoozed", "save", "repo", "number", "until", "plugin", "arg"} {
		if a.Given(name) {
			return nil, InvalidArg(name, "the Snooze dialog asks for a date and a time: give %s without ask", name)
		}
	}
	params := map[string]string{"thread": strings.Join(ids, ",")}
	if a.Given("at") {
		t, err := parseSnoozeUntil(a.String("at"), time.Now(), time.Local)
		if err != nil {
			return nil, InvalidArg("at", "%v", err)
		}
		params["at"] = strconv.FormatInt(t.UnixMilli(), 10)
	}
	return params, nil
}

// snoozeRequest is the request thread.snooze's args ask for: at parsed for now in the local
// zone, or save, or an event (a pull request or plugin). At most one may be given; none is at's
// default, the user's default snooze, which may be save.
func snoozeRequest(a Args, now time.Time) (SnoozeThreadParams, error) {
	req := SnoozeThreadParams{ID: a.String("thread")}
	save, hasAt := a.Bool("save"), a.Given("at")
	ev, err := snoozeEvent(a)
	if err != nil {
		return SnoozeThreadParams{}, err
	}
	if ev != nil {
		if save || hasAt {
			return SnoozeThreadParams{}, InvalidArg("at", "give one of at, save, a pull request (repo and number) or plugin")
		}
		req.Event = ev
		return req, nil
	}
	at := a.String("at")
	if !hasAt && !slices.Contains(SnoozeDefaults, at) {
		at = SnoozeDefaultFallback // a setting that is no preset
	}
	switch {
	case save && hasAt:
		return SnoozeThreadParams{}, InvalidArg("at", "give at or save, not both")
	case save || !hasAt && at == SnoozeSave:
		req.Save = true
		return req, nil
	}
	t, err := parseSnoozeUntil(at, now, time.Local)
	if err != nil {
		return SnoozeThreadParams{}, InvalidArg("at", "%v", err)
	}
	req.Until = t
	return req, nil
}

// snoozeEvent is the event thread.snooze's pull request (repo and number, with until) or plugin
// (with arg) ask for; nil when neither is given.
func snoozeEvent(a Args) (*v1.SnoozeEvent, error) {
	pr, err := wakePR(a, true)
	if err != nil {
		return nil, err
	}
	plugin := strings.TrimSpace(a.String("plugin"))
	args, err := parseWakeArgs(a.String("arg"))
	switch {
	case err != nil:
		return nil, err
	case pr != "" && plugin != "":
		return nil, InvalidArg("plugin", "give a pull request (repo and number) or plugin, not both")
	case a.Has("until") && pr == "":
		return nil, InvalidArg("until", "until goes with a pull request (repo and number); give a time as at")
	case len(args) > 0 && plugin == "":
		return nil, InvalidArg("arg", "arg goes with plugin")
	case pr != "":
		return &v1.SnoozeEvent{PullRequest: pr, Condition: a.String("until")}, nil
	case plugin != "":
		return &v1.SnoozeEvent{Plugin: plugin, Args: args}, nil
	}
	return nil, nil
}

// snoozeThreads is thread.snooze given several threads: each is snoozed until the same time or saved
// for later, as req says, past one that fails (eachThread).
func snoozeThreads(ctx context.Context, b ThreadBackend, c Context, ids []string, req SnoozeThreadParams) Result {
	verb, tail := "snoozed", " until the event"
	switch {
	case req.Save:
		verb, tail = "saved", " for later"
	case !req.Until.IsZero():
		tail = " until " + formatSnoozeTime(req.Until, time.Now(), time.Local)
	}
	res := eachThread(ctx, ids, verb, func(ctx context.Context, id string) error {
		one := SnoozeThreadParams{ID: id, Until: req.Until, Save: req.Save, Event: req.Event, ByThreadID: askingThread(c)}
		_, err := b.Snooze(ctx, one)
		return err
	})
	return afterCount(res, verb, tail)
}
