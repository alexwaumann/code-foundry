package command

import (
	"regexp"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The check of the actions a page names. A page that calls a plugin's command with cf.invoke, or
// anything else with cf.run, or an action with another's argument, shows fine and fails only when
// somebody presses the button, which page.check does not do.

// WarnUnknownAction takes the calls, each with what is wrong with it.
const WarnUnknownAction = "page calls actions in a way that always fails: %s. The code-foundry-pages skill's reference/verbs.md has " +
	"what goes through cf.invoke and what through cf.run, with their arguments"

// unknownActionMax is how many calls the warning names.
const unknownActionMax = 8

// invokeCall is a call of an action or a verb by a literal name, up to the name's end. The client is view
// where the page imports it (viewImport).
var (
	invokeCall = regexp.MustCompile(`\b(cf|cfView|view)\.(invoke|run)\(\s*(?:"([^"\n]*)"|'([^'\n]*)')\s*([,)])`)
	viewImport = regexp.MustCompile(`["']@cf/view["']`)
	// literalKey is the name of an object literal's member: name: value, "name": value or name.
	literalKey = regexp.MustCompile(`^(?:([A-Za-z_$][\w$]*)|"([^"]*)"|'([^']*)')\s*(?::|$)`)
)

func init() {
	pageListChecks = append(pageListChecks, pageListCheck{WarnUnknownAction, unknownActions})
}

// unknownActions are the page's calls of what is no action, or with an argument that the action
// does not take, in the order they come. Only what is written out is looked at.
func unknownActions(p page) []string {
	var out []string
	for _, m := range invokeCall.FindAllStringSubmatchIndex(p.text, -1) {
		client := p.text[m[2]:m[3]]
		if client == "view" && !viewImport.MatchString(p.text) {
			continue // an object of the page's own
		}
		name := group(p.text, m, 3) + group(p.text, m, 4)
		does := group(p.text, m, 2)
		call := client + "." + does + `("` + name + `")`
		op, ok := pageapi.Lookup(name)
		ok = ok && !op.PluginPagesOnly()
		if does == "run" && (client != "cf" || p.self || (!ok && pluginCommandName(name))) {
			continue // no cf.run, or a plugin's command
		}
		var wrong string
		switch {
		case does == "run" && !ok:
			wrong = call + " (cf.run runs a plugin's own commands alone, plugin.<name>.<command>)"
		case does == "run" && op.Kind == pageapi.Read:
			wrong = call + " (a read: use cf.read or cf.watch)"
		case does == "run":
			wrong = call + " (an action: use cf.invoke, with its arguments in camelCase)"
		case !ok:
			wrong = call + " (no such action)"
			if !p.self && pluginCommandName(name) {
				wrong = call + " (no such action; a plugin's command goes through cf.run)"
			}
		case op.Kind == pageapi.Read:
			wrong = call + " (a read: use " + client + ".read or " + client + ".watch)"
		case p.text[m[10]] == ',':
			takes := pageapi.Names(op.OutsideArgs())
			var not []string
			for _, k := range literalKeys(p.text, m[11]) {
				if !slices.Contains(takes, k) && !slices.Contains(not, k) {
					not = append(not, k)
				}
			}
			if len(not) == 0 {
				continue
			}
			wrong = call + " (does not take " + strings.Join(not, ", ") + "; it takes " + strings.Join(takes, ", ") + ")"
			if len(takes) == 0 {
				wrong = call + " (takes no arguments)"
			}
		default:
			continue
		}
		if slices.Contains(out, wrong) {
			continue
		}
		if len(out) == unknownActionMax {
			return append(out, "…")
		}
		out = append(out, wrong)
	}
	return out
}

// group is submatch n of a match's indexes, "" for one that did not take part.
func group(s string, m []int, n int) string {
	if m[2*n] < 0 {
		return ""
	}
	return s[m[2*n]:m[2*n+1]]
}

// literalKeys are the member names of the object literal that the argument at s[i:] is, none if it
// is something else. A spread or a computed name says nothing.
func literalKeys(s string, i int) []string {
	i = skipSpace(s, i)
	if i >= len(s) || s[i] != '{' {
		return nil
	}
	end := closeOf(s, i)
	if end < 0 {
		return nil
	}
	var out []string
	for i++; i < end; i++ {
		// A member starts here.
		i = skipSpace(s, i)
		if m := literalKey.FindStringSubmatch(s[i:memberEnd(s, i, end)]); m != nil {
			out = append(out, m[1]+m[2]+m[3])
		}
		i = memberEnd(s, i, end)
	}
	return out
}

// memberEnd is where the member that starts at s[i] ends: at its comma, or at end.
func memberEnd(s string, i, end int) int {
	for i < end {
		if j := skipJS(s, i); j != i {
			i = j
			continue
		}
		switch s[i] {
		case ',':
			return i
		case '(', '[', '{':
			if j := closeOf(s, i); j >= 0 {
				i = j
			}
		}
		i++
	}
	return end
}

// skipSpace is the first index from i on that is neither white space nor in a comment.
func skipSpace(s string, i int) int {
	for i < len(s) {
		if strings.IndexByte(" \t\r\n", s[i]) >= 0 {
			i++
			continue
		}
		if j := skipJS(s, i); s[i] == '/' && j != i {
			i = j
			continue
		}
		break
	}
	return i
}

// pluginCommandName reports whether name is spelt as a plugin's command, plugin.<name>.<command>.
// The host's own plugin.* verbs are spelt so too; a page is refused them when it runs them, and
// the check, which reads only text, lets them be.
func pluginCommandName(name string) bool {
	rest, ok := strings.CutPrefix(name, "plugin.")
	return ok && strings.Contains(rest, ".")
}
