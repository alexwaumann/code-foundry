package settings

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"regexp"
	"strings"

	"github.com/BurntSushi/toml"
)

// RenamedKeybinding is a keybinding that RenameKeybindings moved from one call to another.
type RenamedKeybinding struct {
	From, To string
}

// RenameKeybindings gives the keybindings that the user has set in the settings file at path the
// names that their commands have now: renamed says what a call is called (command.Renamed), false
// for one that kept its name. `"pane.focus.left" = "cmd+alt+u"` becomes
// `"pane.focus left" = "cmd+alt+u"`.
//
// It is for an upgrade to run once, before the store opens the file, and it does the same for the
// copy of the last file that parsed. It changes the names and nothing else, so comments and
// everything that the app does not understand stay. A name that it cannot change stays too, and
// the store says of it in Settings what the command is called now: a file that does not parse
// (the error is ErrFileInvalid), a call that is bound already, a new call with a <placeholder>, or
// a key that is spread over a [keybindings.pane] table. No file is no error.
func RenameKeybindings(path string, renamed func(call string) (string, bool)) ([]RenamedKeybinding, error) {
	moved, err := renameKeybindings(path, renamed)
	_, copyErr := renameKeybindings(path+LastGoodSuffix, renamed)
	return moved, errors.Join(err, copyErr)
}

func renameKeybindings(path string, renamed func(string) (string, bool)) ([]RenamedKeybinding, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("settings: read %s: %w", path, err)
	}
	var doc map[string]any
	if _, err := toml.Decode(string(data), &doc); err != nil {
		return nil, fmt.Errorf("%w: %s: %w", ErrFileInvalid, path, err)
	}
	bound := map[string]string{}
	if tbl, ok := doc[GroupKeybindings].(map[string]any); ok {
		flatten(bound, GroupKeybindings, tbl)
	}
	var moved []RenamedKeybinding
	lines, table := strings.SplitAfter(string(data), "\n"), ""
	for i, line := range lines {
		if m := tableHeader.FindStringSubmatch(line); m != nil {
			table = m[1]
			continue
		}
		m := tableKey.FindStringSubmatchIndex(line)
		if table != GroupKeybindings || m == nil {
			continue
		}
		from := keyName(line[m[2]:m[3]])
		to, ok := renamed(from)
		if !ok || strings.Contains(to, "<") {
			continue
		}
		if _, is := bound[KeybindingKey(from)]; !is {
			continue // a line inside a longer string
		}
		if _, taken := bound[KeybindingKey(to)]; taken {
			continue
		}
		lines[i] = line[:m[2]] + tomlString(to) + line[m[3]:]
		bound[KeybindingKey(to)] = ""
		moved = append(moved, RenamedKeybinding{From: from, To: to})
	}
	if len(moved) == 0 {
		return nil, nil
	}
	return moved, writeAtomic(path, []byte(strings.Join(lines, "")))
}

var (
	// tableHeader is a line [name], and tableKey one `key = value`: a key in quotes, or a bare one
	// with dots, which is the same key.
	tableHeader = regexp.MustCompile(`^\s*\[\s*([^\[\]]+?)\s*\]`)
	tableKey    = regexp.MustCompile(`^\s*("[^"\\]*"|'[^']*'|[A-Za-z0-9_-]+(?:\s*\.\s*[A-Za-z0-9_-]+)*)\s*=`)
)

// keyName is the key that text, a key as the file has it, names.
func keyName(text string) string {
	if strings.HasPrefix(text, `"`) || strings.HasPrefix(text, `'`) {
		return text[1 : len(text)-1]
	}
	parts := strings.Split(text, ".")
	for i, p := range parts {
		parts[i] = strings.TrimSpace(p)
	}
	return strings.Join(parts, ".")
}
