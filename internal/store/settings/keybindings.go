package settings

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
)

func isKeybindingKey(k string) bool { return strings.HasPrefix(k, keybindingKeyPrefix) }

// resolveKeybindings validates the keybinding overrides in raw. Each must parse (see
// command.ValidateBinding) or be "none", and, once cmds is known, name a registered
// command and not collide with another command's effective chord. A rejected override
// is reported and the command keeps its default. Overrides may swap chords: A and B can
// trade defaults in one change.
//
// A default of a command marked KeybindingsYield is the exception: an override that binds
// its chord to another command wins, and the yielding command goes without that chord (its
// value reads "none"); an override of its own takes it back. Those commands are listed in
// yielded. No issue: an issue says a value in the file is ignored, and none is (the CLI's
// settings warning, the file's "# Ignored:" lines).
//
// A command is named as a person writes the call: "tab.close", or "pane.focus left" for one of
// its rows. Any spelling of a call is read, and the file gets the one of command.FormatCall.
//
// It returns the accepted overrides (call -> canonical chord or "none"), the commands
// that yielded their only default, every command's effective value by settings key, and
// the issues.
func resolveKeybindings(raw map[string]string, cmds []CommandInfo) (over map[string]string, yielded []string, values map[string]string, issues []Issue) {
	known := make(map[string]CommandInfo, len(cmds))
	for _, c := range cmds {
		known[c.Name] = c
	}
	over = map[string]string{}
	field := Field{Type: Keybinding}
	for k, v := range sameKeys(cmds, raw) {
		if !isKeybindingKey(k) || v == "" {
			continue
		}
		name := strings.TrimPrefix(k, keybindingKeyPrefix)
		if cmds != nil {
			ci, ok := known[name]
			if !ok {
				issues = append(issues, Issue{k, unknownCall(cmds, name)})
				continue
			}
			if ci.NoKeybinding {
				issues = append(issues, Issue{k, fmt.Sprintf("%s cannot have a keybinding", name)})
				continue
			}
		}
		c, err := field.parse(v)
		if err != nil {
			issues = append(issues, Issue{k, err.Error()})
			continue
		}
		over[name] = c
	}

	if cmds != nil {
		// Drop colliding overrides until none collide. Reverting one may expose its
		// default to another override, hence the loop; it ends because every pass
		// removes at least one override and defaults only share a chord on purpose
		// (TestKeybindingsAreUniqueAndNotReserved).
		for {
			owners := map[string][]string{} // chord -> commands
			taken := overriddenChords(over)
			for _, c := range cmds {
				for _, chord := range yieldTo(c, over, taken) {
					owners[chord] = append(owners[chord], c.Name)
				}
			}
			var drop []string
			for chord, names := range owners {
				// Commands that share a default keep sharing it when one is set to it by hand.
				if len(names) < 2 || !slices.ContainsFunc(names, func(n string) bool {
					return !slices.Contains(effectiveChords(known[n], nil), chord)
				}) {
					continue
				}
				for _, n := range names {
					if _, ok := over[n]; ok {
						others := slices.DeleteFunc(slices.Clone(names), func(o string) bool { return o == n })
						// Ids, for the CLI and settings.toml; the GUI's keybindingMessage reads this sentence back into titles (store_test.go pins it).
						issues = append(issues, Issue{KeybindingKey(n), fmt.Sprintf("%s is already bound to %s", chord, strings.Join(others, ", "))})
						drop = append(drop, n)
					}
				}
			}
			if len(drop) == 0 {
				break
			}
			for _, n := range drop {
				delete(over, n)
			}
		}
	}

	values = make(map[string]string, len(cmds)+len(over))
	taken := overriddenChords(over)
	for _, c := range cmds {
		if c.NoKeybinding {
			continue // no field, so no value
		}
		v := ""
		if len(c.Keybindings) > 0 {
			v, _ = command.NormalizeChord(c.Keybindings[0])
		}
		if _, own := over[c.Name]; !own && c.KeybindingsYield {
			if left := yieldTo(c, over, taken); len(left) == 0 && v != "" {
				v = KeybindingNone
				yielded = append(yielded, c.Name)
			} else if len(left) > 0 {
				v = left[0]
			}
		}
		values[KeybindingKey(c.Name)] = v
	}
	for name, c := range over {
		values[KeybindingKey(name)] = c
	}
	return over, yielded, values, dedupeIssues(issues)
}

// sameCall is call spelled as cmds have it ("pane.focus --direction left" is "pane.focus left"),
// or as it is when no command reads it.
func sameCall(cmds []CommandInfo, call string) string {
	name := command.CallName(call)
	i := slices.IndexFunc(cmds, func(c CommandInfo) bool { return command.CallName(c.Name) == name })
	if i < 0 || name == call {
		return call
	}
	args, err := command.ParseCall(cmds[i].Args, call)
	if err != nil {
		return call
	}
	return command.FormatCall(name, cmds[i].Args, args)
}

// unknownCall is why a keybinding for call is ignored: the command has another name now, there
// is none, or it has no such row.
func unknownCall(cmds []CommandInfo, call string) string {
	if why := command.WhyGone(call); why != "" {
		return why
	}
	name := command.CallName(call)
	var rows []string
	for _, c := range cmds {
		if command.CallName(c.Name) == name && !c.NoKeybinding {
			rows = append(rows, strconv.Quote(c.Name))
		}
	}
	if name == call || len(rows) == 0 {
		return fmt.Sprintf("unknown command %q", call)
	}
	return fmt.Sprintf("%q cannot have a keybinding: want one of %s", call, strings.Join(rows, ", "))
}

// sameKeys is raw with every keybinding key in the one spelling. Of two keys for one call, the
// one that has it already counts.
func sameKeys(cmds []CommandInfo, raw map[string]string) map[string]string {
	out := make(map[string]string, len(raw))
	for k, v := range raw {
		if isKeybindingKey(k) {
			if same := KeybindingKey(sameCall(cmds, strings.TrimPrefix(k, keybindingKeyPrefix))); same != k {
				if raw[same] != "" {
					continue
				}
				k = same
			}
		}
		out[k] = v
	}
	return out
}

// overriddenChords maps each chord an accepted override binds to its command.
func overriddenChords(over map[string]string) map[string]string {
	taken := make(map[string]string, len(over))
	for name, c := range over {
		if c != KeybindingNone {
			taken[c] = name
		}
	}
	return taken
}

// yieldTo is c's effective chords, less those an override binds to another command when c's
// defaults yield (CommandInfo.KeybindingsYield) and c has no override of its own.
func yieldTo(c CommandInfo, over map[string]string, taken map[string]string) []string {
	chords := effectiveChords(c, over)
	if _, own := over[c.Name]; own || !c.KeybindingsYield {
		return chords
	}
	return slices.DeleteFunc(chords, func(ch string) bool { return taken[ch] != "" })
}

// effectiveChords is c's canonical chords after its override, if any.
func effectiveChords(c CommandInfo, over map[string]string) []string {
	if o, ok := over[c.Name]; ok {
		if o == KeybindingNone {
			return nil
		}
		return []string{o}
	}
	out := make([]string, 0, len(c.Keybindings))
	for _, k := range c.Keybindings {
		if n, err := command.NormalizeChord(k); err == nil {
			out = append(out, n)
		}
	}
	return out
}

// KeybindingOverrides converts accepted overrides to command.Overrides.Keybindings.
func KeybindingOverrides(kb map[string]string) map[string][]string {
	out := make(map[string][]string, len(kb))
	for name, c := range kb {
		if c == KeybindingNone {
			out[name] = []string{}
		} else {
			out[name] = []string{c}
		}
	}
	return out
}

func dedupeIssues(in []Issue) []Issue {
	seen := map[Issue]bool{}
	out := in[:0]
	for _, i := range in {
		if !seen[i] {
			seen[i] = true
			out = append(out, i)
		}
	}
	return out
}
