package command

import "context"

// The ShowView names of the find in a page (docs/notes/page-find.md): an action on per-window
// GUI state like ViewFileSearch. page.find opens the find bar over the page with the keyboard,
// or over the page on screen when none has it (or focuses the bar and selects its query);
// page.find.next and page.find.previous make the next or previous match current, opening the
// bar when it is closed. A window with no such page on screen ignores them.
const (
	ViewPageFind         = "page.find"
	ViewPageFindNext     = "page.find.next"
	ViewPageFindPrevious = "page.find.previous"
)

// pageFindCommands are page.find, page.find.next and page.find.previous, for the pages that
// plugins draw, for self-contained ones and for any HTML page shown as one. Their chords are thread.find's (SharedChords): the
// GUI runs them while the keyboard is in such a page or on its tab, and the app keeps them from
// the page, whatever it listens to. The GUI's palette lists them only while a page is on screen
// (keys/bindings.ts inPalette). The CLI's reach every window through ShowView.
func (d ViewDeps) pageFindCommands() []Command {
	// Not in the agents' index: a bar in the user's window, and an agent reads the page itself.
	cmd := func(name, title, desc, chord string) Command {
		return Command{
			Name:        name,
			JSON:        emitJSON,
			Title:       title,
			Description: desc,
			Category:    "View",
			NoIndex:     true,
			Keybindings: []string{chord},
			Run: func(_ context.Context, uctx Context, _ Args) (Result, error) {
				return EmitTo(d.Emitter, showViewIntent(name, nil)).CLIResult(uctx), nil
			},
		}
	}
	return []Command{
		cmd(ViewPageFind, "Find in Page",
			"Find in the page on screen: a plugin's or an HTML page. Searches the text it shows; case-sensitive once the query has a capital letter.", "cmd+f"),
		cmd(ViewPageFindNext, "Find Next in Page",
			"Next match in the page. Opens the page's find bar when it is closed.", "cmd+g"),
		cmd(ViewPageFindPrevious, "Find Previous in Page",
			"Previous match in the page. Opens the page's find bar when it is closed.", "cmd+shift+g"),
	}
}
