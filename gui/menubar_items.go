package main

import "strings"

// What the menu bar item's menu holds (docs/notes/dictation-menu-bar.md). A feature adds a
// menuSection in a file of its own and main lists it; menubar_item_darwin.go draws them. The menu is
// made afresh as it opens, so it is always right and nothing has to tell it of a change, and it is
// never rebuilt while it shows.

// menuItem is one line of the menu.
type menuItem struct {
	title string
	// chord is the keybinding shown beside it, in canonical form ("alt+shift+v"), "" for none. It
	// is only shown: the menu does not make it work.
	chord    string
	checked  bool
	disabled bool
	// submenu makes it a menu of its own; do is not called then.
	submenu []menuItem
	// do runs on a goroutine of its own.
	do func()
	// separator is a line between two groups; nothing else is set.
	separator bool
}

// menuSection is a group of items as they are now, none to be left out. It is called on the main
// thread with the menu about to show, so it waits for nothing: not the daemon, not a lock that is
// held over a call to the main thread.
type menuSection func() []menuItem

// barMenu is the menu: its sections, and what each line of the menu last built does. sections is
// set before the item first shows; the rest belongs to the main thread.
type barMenu struct {
	sections []menuSection
	// shown is told as the menu opens and closes, on the main thread: it returns at once. May be nil.
	shown func(open bool)

	actions []func()
}

// build is the menu's items now, with a separator between the groups. Whoever draws them asks
// number for each one's tag.
func (m *barMenu) build() []menuItem {
	m.actions = nil
	var out []menuItem
	for _, section := range m.sections {
		items := section()
		if len(items) == 0 {
			continue
		}
		if len(out) > 0 {
			out = append(out, menuItem{separator: true})
		}
		out = append(out, items...)
	}
	return out
}

// number is the tag of an item that does something: picked gets it back.
func (m *barMenu) number(do func()) int {
	m.actions = append(m.actions, do)
	return len(m.actions) - 1
}

// picked runs the item with the tag.
func (m *barMenu) picked(tag int) {
	if tag >= 0 && tag < len(m.actions) && m.actions[tag] != nil {
		go m.actions[tag]()
	}
}

func (m *barMenu) opened(open bool) {
	if m.shown != nil {
		m.shown(open)
	}
}

// menuLine makes text one line of at most most characters, the last a "…" where it was cut.
func menuLine(text string, most int) string {
	line := []rune(strings.Join(strings.Fields(strings.ToValidUTF8(text, "")), " "))
	if len(line) <= most {
		return string(line)
	}
	return strings.TrimRight(string(line[:most-1]), " ,.;:") + "…"
}

// NSEventModifierFlags' bits.
const (
	keyMaskShift   uint = 1 << 17
	keyMaskControl uint = 1 << 18
	keyMaskOption  uint = 1 << 19
	keyMaskCommand uint = 1 << 20
)

// menuKeys are the keys AppKit has a character of its own for, where the chord spells it out
// (NSEvent.h's function keys).
var menuKeys = map[string]string{
	"enter": "\r", "tab": "\t", "space": " ", "backspace": "\b", "escape": "\x1b", "delete": "\uf728",
	"home": "\uf729", "end": "\uf72b", "pageup": "\uf72c", "pagedown": "\uf72d",
	"arrowup": "\uf700", "arrowdown": "\uf701", "arrowleft": "\uf702", "arrowright": "\uf703",
	"f1": "\uf704", "f2": "\uf705", "f3": "\uf706", "f4": "\uf707", "f5": "\uf708", "f6": "\uf709",
	"f7": "\uf70a", "f8": "\uf70b", "f9": "\uf70c", "f10": "\uf70d", "f11": "\uf70e", "f12": "\uf70f",
}

// menuKeyEquivalent is chord as an NSMenuItem shows it: "" for none, and for one that is no hot key.
func menuKeyEquivalent(chord string) (key string, modifiers uint) {
	if h, err := parseHotKey(chord); err != nil || h == (hotKey{}) {
		return "", 0
	}
	parts := strings.Split(chord, "+")
	for _, m := range parts[:len(parts)-1] {
		modifiers |= map[string]uint{"shift": keyMaskShift, "ctrl": keyMaskControl, "alt": keyMaskOption, "cmd": keyMaskCommand}[m]
	}
	key = parts[len(parts)-1]
	if k, ok := menuKeys[key]; ok {
		key = k
	}
	return key, modifiers
}
