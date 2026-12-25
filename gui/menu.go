package main

import (
	"slices"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// EventRunCommand is emitted to the frontend by app menu items that run something in the
// window: the data is a registry command name (thread.new, settings.open, ...) or the
// name of a GUI view action (menuViewActions in gui/frontend/src/keys/menu.ts). The page
// starts it exactly as the palette would, so the menu adds no user action of its own.
const EventRunCommand = "app:run-command"

// reportIssueURL is opened in the browser by Help > Report an Issue….
const reportIssueURL = "https://github.com/alexwaumann/code-foundry/issues/new"

// menuCommand is a menu item that runs command in the window: a call, as the palette lists it
// ("thread.next waiting").
type menuCommand struct {
	label   string
	command string
}

// No item here has a key equivalent. Every chord these commands have belongs to the page
// (keybindings the user can rebind, or GUI view actions), and a native key equivalent
// fires whenever the page leaves the key unhandled, e.g. while a text field has focus or
// after the user rebound the command (see appMenu). So the menu shows no chords; the
// palette and the Keyboard Shortcuts overlay list them.

// settingsItem follows Check for Updates… in the Code Foundry menu.
var settingsItem = menuCommand{"Settings…", "settings.open"}

// Each inner slice is a group between separators. The window roles follow in appMenu.
var fileMenu = [][]menuCommand{
	{{"New Thread", "thread.new"}, {"Add Project…", "project.add"}},
	{{"Go to File…", "file.goto"}, {"Save File", "file.write"}},
	{{"Reopen Closed Tab or Pane", "tab.reopen"}, {"Close Tab", "tab.close"}, {"Close Pane", "pane.close"}},
}

var viewMenu = [][]menuCommand{
	{{"Command Palette…", "palette.open"}, {"Toggle Sidebar", "view.sidebar"}},
	{{"Zoom In", "view.zoom.in"}, {"Zoom Out", "view.zoom.out"}, {"Reset Zoom", "view.zoom.reset"}},
	{{"Toggle Full Screen Pane", "pane.fullscreen"}},
}

var archiveItem = menuCommand{"Archive", "thread.archive"}
var snoozeItem = menuCommand{"Snooze…", "thread.snooze"}

var threadMenu = [][]menuCommand{
	{{"Rename Thread", "thread.rename"}, {"Fork Thread", "thread.fork"}, snoozeItem, archiveItem},
	{{"Next Thread Needing You", "thread.next waiting"}, {"Next Finished Thread", "thread.next done"}},
}

var terminalMenu = [][]menuCommand{
	{{"New Terminal", "terminal.new"}, {"New Terminal in Home Folder", "terminal.new --no-thread"}},
	{{"Toggle Quick Terminal", "terminal.quick"}, {"Cycle Thread Terminals", "terminal.cycle"}},
}

// helpMenu is the Help menu's command items, one slice per separated group. Report an
// Issue… (a URL, not a command) follows them below a separator. The first two open the
// help overlay on its Guide and Keyboard shortcuts tabs: GUI view actions, not help.open
// (a toggle), so picking one while the overlay shows switches its tab.
var helpMenu = [][]menuCommand{
	{{"Getting Started", "help.guide"}, {"Keyboard Shortcuts and Help", "help.shortcuts"}},
}

// The window owns availability. Only these items participate, never AppKit roles.
// Built once before launch. Until the first report the page cannot handle clicks.
type commandItems map[string]*application.MenuItem

func (items commandItems) add(m *application.Menu, groups [][]menuCommand, run func(command string)) {
	for i, g := range groups {
		if i > 0 {
			m.AddSeparator()
		}
		for _, c := range g {
			items[c.command] = m.Add(c.label).SetEnabled(false).OnClick(func(*application.Context) { run(c.command) })
		}
	}
}

// SetMenuState mirrors the page's current targets in the native menu. The page
// rechecks them when the click arrives (the focus might already have changed).
func (s *AppService) SetMenuState(enabled []string, archived, snoozed bool) {
	application.InvokeSync(func() { s.menu.update(enabled, archived, snoozed) })
}

func (items commandItems) update(enabled []string, archived, snoozed bool) {
	for name, item := range items {
		if on := slices.Contains(enabled, name); item.Enabled() != on {
			item.SetEnabled(on)
		}
	}
	items.toggleLabel(archiveItem, archived, "Unarchive")
	items.toggleLabel(snoozeItem, snoozed, "Unsnooze")
}

func (items commandItems) toggleLabel(c menuCommand, on bool, label string) {
	if !on {
		label = c.label
	}
	if item := items[c.command]; item != nil && item.Label() != label {
		item.SetLabel(label)
	}
}

// runInWindow returns a func that asks the current window's page to run a command
// (EventRunCommand). With no window open it does nothing.
func runInWindow(app *application.App) func(command string) {
	return func(command string) {
		w := app.Window.Current()
		if w == nil {
			return
		}
		w.EmitEvent(EventRunCommand, command)
	}
}
