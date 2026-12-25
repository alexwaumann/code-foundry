package command

import "context"

// ViewFileGoto is the ShowView name of file.goto: the file finder (Go to File…) over the thread
// on screen, with the params query, its text, and text=true for its Text mode (Search in
// Files…). An action on per-window GUI state like the thread info card's toggle: a window that
// shows a thread with a project opens the finder over it, any other ignores it.
const ViewFileGoto = "file.goto"

// canFindFiles is file.goto's availability: a thread view whose thread has a project or a
// workspace (the GUI sends the thread's primary project, or its workspace for one that runs in
// the workspace's folder). A thread without a project (cwd ~) has no checkout to search, and
// pages have no thread. The CLI (no view) may always ask; windows decide.
func canFindFiles(c Context) bool {
	if c.ActiveView == "" {
		return true
	}
	return c.ActiveView == "thread" && hasThread(c) && (c.ActiveProjectID != "" || c.ActiveWorkspaceID != "")
}

// fileGotoCommand is file.goto. The GUI presents it in the window (keys/bindings.ts): the
// palette's file finder, whose Enter opens a File tab beside the thread; with --text its Text
// mode, the lines of the thread's files that contain the typed text. cmd+shift+p, which the
// command palette gave up (cmd+k stays its chord). The CLI's reaches every window through
// ShowView.
func (d ViewDeps) fileGotoCommand() Command {
	return Command{
		Name:        "file.goto",
		Page:        &PageAction{AfterClick: true},
		JSON:        emitJSON,
		Title:       "Go to File…",
		Description: "Let the user find a file in the thread's checkouts by name and open it as a tab beside the thread (⌘⏎ puts it in the prompt as an @ file instead); with --text, by what is in it, at the line.",
		Category:    "View",
		Keybindings: []string{"cmd+p"},
		Args: []ArgSpec{
			{Name: "query", Type: String, Positional: true, Description: "What the finder starts with"},
			{Name: "text", Type: Bool, Description: "Search the text of the files, not their names"},
		},
		Rows: []Row{{
			Args: map[string]string{"text": "true"}, Title: "Search in Files…", Keybindings: []string{"cmd+shift+p"},
			Description: "Search the text of the thread's checkouts' files and open a match as a tab beside the thread at its line (⌘⏎ puts the file and line in the prompt as an @ file instead).",
		}},
		When: canFindFiles,
		WhyUnavailable: func(c Context) string {
			if c.ActiveView == "thread" && hasThread(c) {
				return "the thread has no project"
			}
			return "no thread is on screen"
		},
		Run: func(_ context.Context, uctx Context, a Args) (Result, error) {
			var params map[string]string
			if q, text := a.String("query"), a.Bool("text"); q != "" || text {
				params = map[string]string{"query": q}
				if text {
					params["text"] = "true"
				}
			}
			return EmitTo(d.Emitter, showViewIntent(ViewFileGoto, params)).CLIResult(uctx), nil
		},
	}
}
