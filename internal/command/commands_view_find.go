package command

import "context"

// ViewFind is the ShowView name of view.find, with the params "in" (file or terminal) and "to"
// (next or previous; none opens the bar): an action on per-window GUI state like
// ViewThreadFind. It opens the find bar of the File tab or the terminal with the keyboard, else
// of the one on screen (or focuses the bar and selects its query); a step makes the next or
// previous match current, opening the bar when it is closed. A window with nothing of the kind
// on screen ignores it.
const ViewFind = "view.find"

// SharedChords maps a call to the one whose default chord it shares: the chord runs the key
// while the keyboard is in its place (a terminal for `view.find terminal`, a File tab for
// `view.find file`, a plugin's page for page.find*), and the value everywhere else. The GUI
// decides at the key press from where the keyboard is (scopedCommand in
// gui/frontend/src/keys/bindings.ts), so a stale command list still gets its own. No other two
// calls may share a chord (TestKeybindingsAreUniqueAndNotReserved).
var SharedChords = map[string]string{
	"view.find terminal":          "thread.find",
	"view.find terminal next":     "thread.find.next",
	"view.find terminal previous": "thread.find.previous",
	"view.find file":              "thread.find",
	"view.find file next":         "thread.find.next",
	"view.find file previous":     "thread.find.previous",
	"page.find":                   "thread.find",
	"page.find.next":              "thread.find.next",
	"page.find.previous":          "thread.find.previous",
}

// canFindInTerminal is whether a terminal has the keyboard, which is what the palette needs to
// list the terminal's rows (the chords do not wait for it).
func canFindInTerminal(c Context) bool { return hasTerminal(c) }

// canSearchFile is whether a thread view is on screen, whose File tabs are linked to it. The
// GUI's palette further lists the file's rows only while a File tab it can search is on screen
// (keys/bindings.ts inPalette), as it does for file.write.
func canSearchFile(c Context) bool { return c.ActiveView == "thread" && hasThread(c) }

// findCommand is view.find, the window's own: the find bar of a terminal, which searches its
// scrollback (only the screen in the alternate screen), and of a File tab, under the tab's
// header, which searches the file's text in view and edit mode alike, and a markdown file's
// rendered text in Rendered. The GUI presents it in the window (keys/bindings.ts). Its chords
// are thread.find's (SharedChords): the GUI runs them while the keyboard is in a terminal or a
// File tab (its code, editor or find bar), and the thread's everywhere else.
func (d ViewDeps) findCommand() Command {
	row := func(in, to, title, desc, chord string, when func(Context) bool) Row {
		args := map[string]string{"in": in}
		if to != "" {
			args["to"] = to
		}
		return Row{Args: args, Title: title, Description: desc, Keybindings: []string{chord}, When: when}
	}
	return Command{
		Name:         "view.find",
		Internal:     ForWindow,
		JSON:         emitJSON,
		Title:        "Find",
		Description:  "Open the find bar of the terminal or the File tab with the keyboard, else of the one on screen, or go to its next or previous match (case-sensitive once the query has a capital letter).",
		Category:     "View",
		NoPalette:    true,
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "in", Type: Enum, Enum: []string{"file", "terminal"}, Required: true, Positional: true, Description: "The find bar of a File tab or of a terminal"},
			{Name: "to", Type: Enum, Enum: []string{"next", "previous"}, Positional: true, Description: "Go to the next or previous match, opening the bar when it is closed (default: open the bar)"},
		},
		Rows: []Row{
			row("terminal", "", "Find in Terminal",
				"Find text in the terminal's scrollback, or only its screen under a full-screen program like vim (case-sensitive once the query has a capital letter).", "cmd+f", canFindInTerminal),
			row("terminal", "next", "Find Next in Terminal",
				"Go to the next match of the terminal's find bar (opens the bar when it is closed).", "cmd+g", canFindInTerminal),
			row("terminal", "previous", "Find Previous in Terminal",
				"Go to the previous match of the terminal's find bar (opens the bar when it is closed).", "cmd+shift+g", canFindInTerminal),
			row("file", "", "Find in File",
				"Find in the File tab. Searches the file a File tab shows, viewed or edited, or a markdown file as rendered; case-sensitive once the query has a capital letter.", "cmd+f", canSearchFile),
			row("file", "next", "Find Next in File",
				"Next match in the File tab. Opens the File tab's find bar when it is closed.", "cmd+g", canSearchFile),
			row("file", "previous", "Find Previous in File",
				"Previous match in the File tab. Opens the File tab's find bar when it is closed.", "cmd+shift+g", canSearchFile),
		},
		Run: func(_ context.Context, uctx Context, a Args) (Result, error) {
			params := map[string]string{"in": a.String("in")}
			if to := a.String("to"); to != "" {
				params["to"] = to
			}
			return EmitTo(d.Emitter, showViewIntent(ViewFind, params)).CLIResult(uctx), nil
		},
	}
}
