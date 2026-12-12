package settings

import (
	"cmp"
	"errors"
	"os"
	"slices"
	"strings"
)

// A once clear drops a value from the user's settings one time: the value a file still
// holds from before a change that made it harmful, which a user could also choose on
// purpose now. Unlike retiredChords (a value that is never wanted, cleared by decode on
// every read), it is cleared only until the user has had the chance to choose: once the
// settings file no longer holds it, the clear's id goes into the marker file beside the
// settings file (settings.toml.cleared), and from then on the value is the user's again.
//
// While a clear is pending, the value is dropped from every load, with no issue, so the
// next save leaves it out; the file itself is left alone until then, so nothing else in
// it is rewritten. It is done when:
//   - a load reads the file and it does not hold the value (never had it, or the user
//     changed it by hand), or
//   - the app saves the file (Update): the saved file leaves the value out, or holds the
//     one the user just chose.
type onceClear struct {
	// id is recorded in the marker file once the clear is done. Never reuse one.
	id string
	// key is the setting cleared.
	key string
	// stale reports whether the file's value is the one to clear: the value as written,
	// a retired model included (decodeWritten), not its replacement.
	stale func(written string) bool
}

// onceClears are the one-time clears, in the order they were added.
//
// terminal.new-none: until 2026-11-12 the shell window ran cmd+t itself, ahead of the
// registry's bindings, so a [keybindings] "terminal.new" = "none" from the classic window
// did nothing there. Since the commands' keybindings are the shell's keymap (90669a9c7,
// 57035987a) it unbinds cmd+t, and New Terminal has no key (docs/notes/keybinding-reset-default.md).
//
// models.utility-sonnet-5-5: when Sonnet 5.5 became the utility model's default
// (2026-12), every user's models.utility went back to it once, whatever it held (one
// read from the moved key threads.naming_model too: decode renames it first), so everyone
// runs the app's small jobs on the new default; a model picked after that stays.
//
// threads.default_model-opus-5-5: Opus 5.5 took over from Sonnet 5.5 as the default model
// of new threads (2026-12). A file that held the old default (Sonnet 5.5, or a retired
// Sonnet, each the default in its time) follows the new one; any other model is the
// user's choice and stays, and so does Sonnet 5.5 picked after that. Haiku 4.5 stays too,
// though it reads as Sonnet 5.5 now: it was picked, never a default.
var onceClears = []onceClear{
	{id: "terminal.new-none-2026-11", key: KeybindingKey("terminal.new"), stale: isKeybindingNone},
	{id: utilityModelReset, key: KeyUtilityModel, stale: func(string) bool { return true }},
	{id: defaultModelOpus, key: KeyDefaultModel, stale: func(written string) bool { return slices.Contains(defaultModelsBeforeOpus, written) }},
}

// defaultModelOpus is the id of the once clear that moved a threads.default_model still
// on an old default to Opus 5.5.
const defaultModelOpus = "threads.default_model-opus-5-5-2026-12"

// defaultModelsBeforeOpus are the old defaults that clear moves: Sonnet 5.5 and the
// retired Sonnets it replaced.
var defaultModelsBeforeOpus = []string{"claude-sonnet-5-5[1m]", "claude-sonnet-5[1m]", "claude-sonnet-4-6[1m]"}

// utilityModelReset is the id of the once clear that put models.utility back to its
// default when Sonnet 5.5 became it.
const utilityModelReset = "models.utility-sonnet-5-5-2026-12"

func isKeybindingNone(raw string) bool {
	v, err := Field{Type: Keybinding}.parse(raw)
	return err == nil && v == KeybindingNone
}

// ClearedSuffix names the marker file of the once clears that are done, beside the
// settings file (settings.toml.cleared): one id per line.
const ClearedSuffix = ".cleared"

func (s *Store) clearedPath() string { return s.opts.Path + ClearedSuffix }

// readCleared loads the marker file into s.cleared. A missing file means none is done; an
// unreadable one is logged and treated the same (the clears only drop stale values).
func (s *Store) readCleared() {
	s.cleared = map[string]bool{}
	data, err := os.ReadFile(s.clearedPath())
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			s.log.Warn("settings: could not read the cleared values' marker", "path", s.clearedPath(), "err", err)
		}
		return
	}
	for _, id := range strings.Fields(string(data)) {
		s.cleared[id] = true
	}
}

// applyOnceClears drops the pending clears' stale values from raw. written is what the
// file wrote where raw holds a retired model's replacement (decodeWritten). fromFile is
// set when raw is what the settings file holds now (not the last-good copy): a pending
// clear whose stale value it lacks is done. s.mu held (or Open).
func (s *Store) applyOnceClears(raw, written map[string]string, fromFile bool) {
	var done []string
	for _, c := range onceClears {
		if s.cleared[c.id] {
			continue
		}
		if v, ok := raw[c.key]; ok && c.stale(cmp.Or(written[c.key], v)) {
			delete(raw, c.key)
			s.log.Info("settings: cleared a value left from before a change", "key", c.key, "value", v, "clear", c.id)
			continue
		}
		if fromFile {
			done = append(done, c.id)
		}
	}
	s.markCleared(done)
}

// markPendingCleared marks every pending clear done: the app has just written the file.
// s.mu held.
func (s *Store) markPendingCleared() {
	var done []string
	for _, c := range onceClears {
		if !s.cleared[c.id] {
			done = append(done, c.id)
		}
	}
	s.markCleared(done)
}

// markCleared records ids as done, in memory and in the marker file. A failed write is
// logged: this process keeps them done, and a later start clears again only a value the
// file still holds.
func (s *Store) markCleared(ids []string) {
	if len(ids) == 0 {
		return
	}
	for _, id := range ids {
		s.cleared[id] = true
	}
	all := make([]string, 0, len(s.cleared))
	for id := range s.cleared {
		all = append(all, id)
	}
	slices.Sort(all)
	if err := writeAtomic(s.clearedPath(), []byte(strings.Join(all, "\n")+"\n")); err != nil {
		s.log.Warn("settings: could not record the cleared values", "path", s.clearedPath(), "err", err)
	}
}
