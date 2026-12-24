package upgrade

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/BurntSushi/toml"
)

// renameKeys is the Run of a step that gives the keys a user has changed the names that their
// commands have now. table is the old names of one area and their calls, a copy of what
// internal/command's renamed had when the area was renamed: a step reads what it was written
// for, and that table changes as later areas are renamed.
//
// In settings.toml and in the copy beside it of the last file that parsed, `"pane.focus.left" =
// "cmd+alt+u"` becomes `"pane.focus left" = "cmd+alt+u"`. Only the names change, so comments and
// what the app does not know stay. A name that cannot change stays too, and Settings says what
// its command is called now: a call that is bound already, a call with a <placeholder> that no
// key fills, a key spread over a [keybindings.pane] table. A settings.toml that does not parse is
// an error, and the step tries again at the next start, once the user has corrected it.
func renameKeys(table map[string]string) func(context.Context, *Home) error {
	return func(ctx context.Context, h *Home) error {
		path := filepath.Join(h.Paths.Home(), "settings.toml")
		var moved []renamedKey
		// The copy is the store's fallback while the file does not parse: the file goes first, so
		// that the copy is renamed only once the file can be.
		for i, p := range []string{path, path + ".lastgood"} {
			m, err := renameKeysIn(ctx, h, p, table)
			if err != nil && i == 0 {
				return err
			}
			if err != nil {
				h.Log.Warn("upgrade: the last settings file that parsed does not parse; its keys keep their names", "path", p, "err", err)
			}
			if i == 0 {
				moved = m
			}
		}
		for _, m := range moved {
			h.Log.Info("upgrade: a key follows its command to its new name", "from", m.from, "to", m.to)
		}
		return nil
	}
}

type renamedKey struct{ from, to string }

// renameKeysIn renames the keys of the file at path; no file is nothing to rename.
func renameKeysIn(ctx context.Context, h *Home, path string, table map[string]string) ([]renamedKey, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var doc map[string]any
	if err := toml.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("%s does not parse, so the keys in it keep their old names until it does: %w", path, err)
	}
	// bound are the calls that the file binds, a dotted key and a quoted one alike.
	bound := map[string]bool{}
	var walk func(prefix string, tbl map[string]any)
	walk = func(prefix string, tbl map[string]any) {
		for k, v := range tbl {
			if sub, ok := v.(map[string]any); ok {
				walk(prefix+k+".", sub)
			} else {
				bound[prefix+k] = true
			}
		}
	}
	if tbl, ok := doc["keybindings"].(map[string]any); ok {
		walk("", tbl)
	}
	var moved []renamedKey
	lines, section := strings.SplitAfter(string(data), "\n"), ""
	for i, line := range lines {
		if m := tomlTable.FindStringSubmatch(line); m != nil {
			section = m[1]
			continue
		}
		m := tomlKey.FindStringSubmatchIndex(line)
		if section != "keybindings" || m == nil {
			continue
		}
		from := tomlKeyName(line[m[2]:m[3]])
		to, ok := table[from]
		switch {
		case !ok || strings.Contains(to, "<"):
		case !bound[from]: // a line inside a longer string
		case bound[to]:
		default:
			// A call is printable ASCII, which Go quotes as TOML does.
			lines[i] = line[:m[2]] + strconv.Quote(to) + line[m[3]:]
			bound[to] = true
			moved = append(moved, renamedKey{from, to})
		}
	}
	if len(moved) == 0 {
		return nil, nil
	}
	if err := h.Backup(ctx, path); err != nil {
		return nil, err
	}
	return moved, h.Replace(path, []byte(strings.Join(lines, "")))
}

var (
	// tomlTable is a line [name], and tomlKey one `key = value`: a key in quotes, or a bare one
	// with dots, which is the same key.
	tomlTable = regexp.MustCompile(`^\s*\[\s*([^\[\]]+?)\s*\]`)
	tomlKey   = regexp.MustCompile(`^\s*("[^"\\]*"|'[^']*'|[A-Za-z0-9_-]+(?:\s*\.\s*[A-Za-z0-9_-]+)*)\s*=`)
)

// tomlKeyName is the key that text, a key as the file has it, names.
func tomlKeyName(text string) string {
	if strings.HasPrefix(text, `"`) || strings.HasPrefix(text, `'`) {
		return text[1 : len(text)-1]
	}
	parts := strings.Split(text, ".")
	for i, p := range parts {
		parts[i] = strings.TrimSpace(p)
	}
	return strings.Join(parts, ".")
}
