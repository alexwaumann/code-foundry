package command

import "context"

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
// does; with text the Find dialog over every thread's names and messages (ThreadService.Search),
// whose Enter opens a hit in its thread with the thread's find bar on the same match; with search
// that dialog on one agent search (the sidebar's search row, which runs it window-local). The
// CLI's reaches every window through ShowView; agents find threads with thread.list and
// thread.search.
func (d ViewDeps) threadGotoCommand() Command {
	return Command{
		Name:  "thread.goto",
		Page:  &PageAction{AfterClick: true},
		JSON:  emitJSON,
		Title: "Go to Thread",
		Description: "Let the user pick a thread: by name, project or linked pull request number (every thread that is not archived, the current space's first, snoozed ones last), " +
			"or with text by what was said, across every thread (archived ones too), with a preview; Enter opens the message in its thread with the find bar on the match.",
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
			return EmitTo(d.Emitter, showViewIntent(view, params)).CLIResult(uctx), nil
		},
	}
}
