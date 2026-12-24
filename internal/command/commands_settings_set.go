package command

import (
	"fmt"
	"strings"

	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
)

// keyThreadsOpenAs is the setting whose change converts the layout.
const keyThreadsOpenAs = "layout.threads_open_as"

// settingPair is one key and its value of a settings.set call.
type settingPair struct{ key, value string }

// splitSettingPairs are settings.set's keys with their values, in the order given. A repeatable
// arg travels joined by newlines, so with one key its value is whole, a line break and all.
func splitSettingPairs(a Args) ([]settingPair, error) {
	keys := strings.Split(a.String("key"), "\n")
	if len(keys) == 1 {
		return []settingPair{{key: strings.TrimSpace(keys[0]), value: a.String("value")}}, nil
	}
	values := strings.Split(a.String("value"), "\n")
	if len(values) != len(keys) {
		return nil, InvalidArg("value", "%d keys and %d values: give one value for each key, and a value with a line break alone", len(keys), len(values))
	}
	out := make([]settingPair, len(keys))
	for i, k := range keys {
		out[i] = settingPair{key: strings.TrimSpace(k), value: values[i]}
	}
	return out, nil
}

// settingPairs is splitSettingPairs without its error, for the question before the call: a call
// that is wrong is refused when it runs.
func settingPairs(a Args) []settingPair {
	pairs, _ := splitSettingPairs(a)
	return pairs
}

// threadsOpenAsQuestion is what settings.set asks before it switches layout.threads_open_as, and
// its button: the thread tabs and panes the new way closes and the tabs it moves. "" when it
// closes and moves nothing, as toward Tabs, or when the call does not switch it. Nothing is lost,
// so it is asked in the neutral tone.
func threadsOpenAsQuestion(store layoutstore.Store, pairs []settingPair) (message, label string) {
	if store == nil {
		return "", ""
	}
	value := ""
	for _, p := range pairs {
		if p.key == keyThreadsOpenAs {
			value = strings.TrimSpace(p.value)
		}
	}
	mode, err := core.ParseMode(value)
	if value == "" || err != nil || mode == core.ModeTabs {
		return "", ""
	}
	vp := store.Viewport()
	p, err := core.ConformPreview(store.Snapshot().State, mode, vp.Width, vp.Height)
	if err != nil {
		return "", ""
	}
	tabs := p.ThreadTabs + p.Composers
	if tabs+p.Panes+p.Moved == 0 {
		return "", ""
	}
	moved := ""
	switch {
	case p.Moved == 1:
		moved = " 1 other tab moves to a pane of its own."
	case p.Moved > 1:
		moved = fmt.Sprintf(" %d other tabs move to a pane of their own.", p.Moved)
	}
	const nothingLost = "\n\nNothing is lost: those threads stay in the sidebar and keep running, and each one's diff, files and terminals come back when you open it."
	if mode == core.ModePanes {
		closing := ""
		if tabs > 0 {
			closing = fmt.Sprintf(" %s in %s will close.", counted(tabs, "other thread tab", "other thread tabs"), counted(p.Spaces, "space", "spaces"))
		}
		message = "Each pane keeps the thread it is showing now." + closing + moved
		if tabs > 0 {
			message += nothingLost
		}
		return message, "Switch to Panes"
	}
	// A pane closing takes its thread tabs with it; a kept pane's other thread tabs close too, so
	// the tab count says the whole.
	closing := ""
	switch {
	case p.Panes > 0:
		closing = " " + counted(p.Panes, "other thread pane", "other thread panes")
		if tabs > p.Panes {
			closing += " (" + counted(tabs, "thread tab", "thread tabs") + ")"
		}
		closing += " will close."
	case tabs > 0:
		closing = " " + counted(tabs, "other thread tab", "other thread tabs") + " will close."
	}
	message = "Each space keeps the thread pane you used last." + closing + moved
	if tabs+p.Panes > 0 {
		message += nothingLost
	}
	return message, "Switch to Single"
}

// counted is n with the noun for its number.
func counted(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}
