package guide

import (
	"fmt"
	"io"
)

// writeLayoutConventions is `code-foundry guide layout`'s section above its commands: how a
// thread's model reads and arranges the window's spaces, panes and tabs without taking the
// user's focus.
func writeLayoutConventions(w io.Writer) {
	p := func(format string, a ...any) { fmt.Fprintf(w, format+"\n", a...) }
	p("")
	p("## Conventions")
	p("")
	p("- The window is spaces (top bar), each a tree of panes, each pane a strip of tabs. A tab shows a thread, or a")
	p("  surface linked to one (its diff, files, pull requests, terminals), or a page. Read it first: `code-foundry layout")
	p("  get` prints every space with split, pane and tab ids (`--json` for the data); `layout get --thread <id>` has only")
	p("  that thread's tabs.")
	p("- Name what you act on: from inside a thread every space, pane and tab verb needs its id (a unique suffix of 4+")
	p("  characters works; a space also takes its name). The user's focused pane or tab is never a default for you.")
	p("- Never move the user's focus: your verbs leave it where it is. A tab you open or move becomes active in its own")
	p("  pane, and waits behind the focused tab in the focused pane. Pass `--focus` only when the user asked to be taken")
	p("  there; `space focus` and `pane focus` do nothing else, so they need it.")
	p("- Prefer letting placement work: `file open`, `diff open`, `pr open`, `page open`, `mcp open` (and a plugin's `plugin.<name>.show.")
	p("  <surface>`) opens a thread's surface as a tab linked to it, beside it by the app's rules; opening the same one")
	p("  again (a file's path, a pull request, a checkout's diff) uses the open tab. Arrange by hand (`tab move`, `pane")
	p("  move`, `pane resize`) only when the user asked for an arrangement. `tab move` says where: `--beside <pane or tab>`")
	p("  with `--edge` makes a new pane on that side of it, `--pane` adds to a pane's strip (`--index` for a place in it),")
	p("  `--outer` makes a pane along an edge of the space. `pane move --space` moves a pane whole, in one step: the threads")
	p("  whose tabs it holds go to that space too, their other linked tabs placed beside them.")
	p("- `tab close --thread <id>` closes a thread's tab from its space (never archives it); its linked tabs, and those of")
	p("  threads it created whose own tabs are not open there, are remembered and come back with `thread open`.")
}
