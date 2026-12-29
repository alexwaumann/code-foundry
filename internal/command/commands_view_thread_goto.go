package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ViewThreadGoto is the ShowView name of thread.goto: the palette's Go to Thread page, an
// action on per-window GUI state like ViewFileFind. Every window opens it over whatever it
// shows.
const ViewThreadGoto = "thread.goto"

// ViewSearch is the ShowView name of thread.goto --text: the cross-thread Find dialog,
// an action on per-window GUI state like ViewFileFind. Every window opens it over
// whatever it shows.
const ViewSearch = "thread.goto.text"

// threadGotoCommand is thread.goto. The GUI presents it in the window (keys/bindings.ts): a quick
// switcher over every thread that is not archived, whose Enter opens the thread as a sidebar row
// does; with text the Find dialog over every thread's names and messages (thread.search),
// whose Enter opens a hit in its thread with the thread's find bar on the same match; with search
// that dialog on one agent search (the sidebar's search row, which runs it window-local). The
// CLI's reaches every window through ShowView; agents find threads with thread.list and
// thread.search.
func (d ViewDeps) threadGotoCommand() Command {
	return Command{
		Name:   "thread.goto",
		Page:   &PageAction{AfterClick: true},
		JSON:   reflect.TypeFor[pageapi.ThreadGotoResult](),
		Dialog: d.threadPicker(),
		Title:  "Go to Thread",
		Description: "Let the user pick a thread: by name, project or linked pull request number (every thread that is not archived, the current space's first, snoozed ones last), " +
			"or with text by what was said, across every thread (archived ones too), with a preview; Enter opens the message in its thread with the find bar on the match. " +
			"With --pick it opens nothing: the user picks a thread by name in the app, and it answers with that thread.",
		Category: "View",
		Rows: []Row{{Args: map[string]string{"text": "true"}, Title: "Search Threads", Keybindings: []string{"cmd+shift+f"},
			Description: "Find threads by name and messages across every thread (archived ones too), with a preview; Enter opens the message in its thread with the find bar on the match."}},
		Args: []ArgSpec{
			{Name: "query", Type: String, Positional: true, Description: "What to start with in the search field"},
			{Name: "text", Type: Bool, Description: "Search what was said in the threads, not their names"},
			{Name: "search", Type: String, Description: "With text: an agent search to open on (q-…; search.list lists them)"},
		},
		Run: func(_ context.Context, uctx Context, a Args) (Result, error) {
			params := map[string]string{}
			if q := a.String("query"); q != "" {
				params["query"] = q
			}
			view := ViewThreadGoto
			switch {
			case a.String("search") != "" && !a.Bool("text"):
				return Result{}, InvalidArg("search", "search goes with text: the Find dialog on an agent search")
			case a.Bool("text"):
				view = ViewSearch
				if id := a.String("search"); id != "" {
					params["id"] = id
				}
			}
			if len(params) == 0 {
				params = nil
			}
			out := EmitTo(d.Emitter, showViewIntent(view, params)).CLIResult(uctx)
			out.JSON = pageapi.ThreadGotoResult{Windows: out.JSON.(pageapi.ShownInWindows).Windows}
			return out, nil
		},
	}
}

// threadPicker is thread.goto's picker: Go to Thread, where Enter picks the thread for the
// caller (pick) and opens nothing. The window names the thread by its id, and the answer is the
// thread as the daemon has it.
func (d ViewDeps) threadPicker() *AppDialog {
	dlg := &AppDialog{View: ViewThreadGoto, Name: "the Go to Thread picker", Guarded: true, Pick: true}
	dlg.Params = func(_ context.Context, _ Context, a Args) (map[string]string, error) {
		if err := pickByName(a, dlg); err != nil {
			return nil, err
		}
		return pickParams(a), nil
	}
	dlg.Resolve = func(ctx context.Context, _ map[string]string, id string) (Result, error) {
		if d.Thread == nil {
			return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("threads are not configured"))
		}
		t, err := d.Thread.Get(ctx, id, false)
		if err != nil {
			return Result{}, fmt.Errorf("the thread that the user picked, %s: %w", id, err)
		}
		picked := pageapi.PickedThread{ID: t.GetId(), Name: t.GetName()}
		return Result{Message: "the user picked thread " + threadLabel(t), JSON: pageapi.ThreadGotoResult{Thread: &picked}}, nil
	}
	return dlg
}

// pickByName refuses, with pick, what the switcher has the user find by what is in it (text,
// search): a pick takes the thing by its name.
func pickByName(a Args, dlg *AppDialog) error {
	for _, name := range []string{"text", "search"} {
		if a.Given(name) {
			return InvalidArg(name, "%s picks by name: leave out %s", dlg.Name, name)
		}
	}
	return nil
}

// pickParams is a picker's params: the query it starts with, when the call gives one.
func pickParams(a Args) map[string]string {
	params := map[string]string{"pick": "true"}
	if q := a.String("query"); q != "" {
		params["query"] = q
	}
	return params
}
