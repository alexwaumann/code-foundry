package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// command.list is every action and read by name, one of them in full, or what a menu of a
// thread or of a pull request offers of the plugins' commands (docs/PLUGIN-ACTIONS.md). It is
// small by default, since an agent pays for what it reads: a line for each command. The read of
// its name (internal/pageop) gives a page and a plugin only what they may call.

// CatalogQuery is what Catalog lists: every command, or Name alone in full; Kind keeps actions
// or reads; All adds what is internal.
type CatalogQuery struct {
	Name string
	Kind pageapi.CommandKind
	All  bool
}

// owners are who alone may call a command that is internal, in the words of command.list.
var owners = map[Internal]pageapi.CommandOwner{ForWindow: "window", ForUser: "user", ForEmber: "ember", ForSearch: "search", ForUndo: "undo"}

// Refusal is what a caller hears who may not call the command name, which command.list marks as
// owner's alone; "" for one that anybody may call.
func Refusal(owner pageapi.CommandOwner, name string) string {
	for i, o := range owners {
		if o == owner {
			return i.refusal(name)
		}
	}
	return ""
}

// Catalog is the commands as command.list gives them, whoever asks: the read keeps from a page
// and a plugin what they may not call. An internal one is listed with All, or by its name.
func (r *Registry) Catalog(q CatalogQuery) ([]pageapi.Command, error) {
	out := []pageapi.Command{}
	for _, l := range r.Declared() {
		c := l.Command
		switch {
		case q.Name != "" && c.Name != q.Name:
			continue
		case q.Name == "" && c.Internal != Public && !q.All:
			continue
		}
		e := pageapi.Command{
			Name: c.Name, Title: l.Title, Kind: "action", Category: c.Category, Watch: c.watches,
			Confirm: c.Confirm != "", Asks: c.Asks != nil, Internal: owners[c.Internal],
			Dialog: c.Dialog != nil && !c.Dialog.Pick, Pick: c.Dialog != nil && c.Dialog.Pick,
		}
		if c.ReadOnly {
			e.Kind = "read"
		}
		if q.Kind != "" && e.Kind != q.Kind {
			continue
		}
		if q.Name != "" {
			e.Description, e.Args, e.Result = c.Description, catalogArgs(c), resultFields(c.Name)
		}
		out = append(out, e)
	}
	if q.Name != "" && len(out) == 0 {
		if _, ok := r.Get(q.Name); ok {
			return nil, pageapi.Errorf(pageapi.Invalid, "%s is not one of the %ss", q.Name, q.Kind)
		}
		// A plugin's that does not run says what it needs, as Invoke does: the name is right.
		if why := r.WhyAbsent(q.Name); why != "" {
			return nil, Passing("%s", why)
		}
		if why := WhyGone(q.Name); why != "" {
			return nil, pageapi.Errorf(pageapi.Invalid, "there is no command %q; %s", q.Name, why)
		}
		return nil, pageapi.Errorf(pageapi.Invalid, "there is no command %q", q.Name)
	}
	slices.SortFunc(out, func(a, b pageapi.Command) int { return cmp.Compare(a.Name, b.Name) })
	return out, nil
}

// catalogArgs are c's arguments that anybody may give, the positional ones first, as the command
// line takes them.
func catalogArgs(c Command) []pageapi.CommandArgument {
	var out []pageapi.CommandArgument
	for _, a := range c.Args {
		if a.Internal != Public {
			continue
		}
		out = append(out, pageapi.CommandArgument{
			Name: a.Name, Type: pageapi.CommandArgType(a.Type.String()), Description: a.Description,
			Required: a.Required, Positional: a.Positional, Repeatable: a.Repeatable || a.IDList,
			Values: slices.Clone(a.Enum), Default: a.Default, CommandLine: a.CLIOnly,
		})
	}
	slices.SortStableFunc(out, func(a, b pageapi.CommandArgument) int {
		return compareBool(b.Positional, a.Positional)
	})
	return out
}

func compareBool(a, b bool) int {
	switch {
	case a == b:
		return 0
	case a:
		return 1
	}
	return -1
}

// resultFields are the fields of what the command of the operation name gives, as select names
// them; none for a command that no page can call.
func resultFields(name string) []string {
	op, ok := pageapi.Lookup(name)
	if !ok || op.Result() == reflect.TypeFor[pageapi.None]() {
		return nil
	}
	return op.Paths()
}

// RegisterCommandList registers command.list. It prints the read of its name.
func RegisterCommandList(r *Registry) error {
	return r.Register(Command{
		Name: "command.list", Title: "List Commands", Category: "Command", ReadOnly: true, NoPalette: true, NoKeybinding: true,
		JSON:        reflect.TypeFor[pageapi.Commands](),
		Description: pageapi.CommandList.Doc,
		Args: []ArgSpec{
			{Name: "command", Type: String, Positional: true, Description: "Only this one, in full: its arguments, the fields of its --json and who may call it"},
			{Name: "kind", Type: Enum, Enum: pageapi.CommandKind("").Values(), Description: "Only actions, or only reads"},
			{Name: "menu", Type: Enum, Enum: pageapi.PluginMenu("").Values(), Description: "Only the plugins' commands that this menu offers: a thread's (--thread) or a pull request's (--repo, --number)"},
			{Name: "thread", Type: String, ID: ThreadID, Description: "With --menu thread: the thread" + IDHelp},
			{Name: "repo", Type: String, Description: "With --menu pr: the pull request's repository, owner/name"},
			{Name: "number", Type: Int, Description: "With --menu pr: the pull request's number"},
			{Name: "all", Type: Bool, Description: "Also what only the app's window, the user or Ember may call, marked"},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			list, err := readOnce[pageapi.Commands](ctx, r, uctx, pageapi.CommandList.Name, a, nil)
			if err != nil {
				return Result{}, err
			}
			var text string
			switch {
			case a.String("menu") != "":
				text = formatMenu(list.Items)
			case a.String("command") != "" && len(list.Items) == 1:
				text = formatCommand(list.Items[0])
			default:
				text = formatCatalog(list.Items, a.String("kind"))
			}
			return Result{Message: text, JSON: list}, nil
		},
	})
}

// formatCatalog is command.list's text: a line for each command, its name, whether it is a read
// and its title. The columns are not lined up, since an agent pays for every space.
func formatCatalog(items []pageapi.Command, kind string) string {
	reads := 0
	for _, c := range items {
		if c.Kind == "read" {
			reads++
		}
	}
	var b strings.Builder
	switch kind {
	case "":
		fmt.Fprintf(&b, "%s and %s (R: a read, W: --watch follows it).", plural(len(items)-reads, "action"), plural(reads, "read"))
	case "read":
		fmt.Fprintf(&b, "%s (W: --watch follows it).", plural(reads, "read"))
	default:
		fmt.Fprintf(&b, "%s.", plural(len(items), "action"))
	}
	b.WriteString(" One in full: code-foundry command list <name>.\n")
	for _, c := range items {
		line := c.Name
		if c.Kind == "read" && c.Watch {
			line += " (RW)"
		} else if c.Kind == "read" {
			line += " (R)"
		}
		line += ": " + c.Title
		if c.Internal != "" {
			line += " (internal: " + string(c.Internal) + ")"
		}
		b.WriteString(line + "\n")
	}
	return strings.TrimSuffix(b.String(), "\n")
}

// ownerWords say who may call a command, by its internal mark.
var ownerWords = map[pageapi.CommandOwner]string{
	"":       "anybody: the window, the user's terminal, threads, pages and plugins",
	"window": "only the app's window",
	"user":   "only the user, in the window or a terminal of theirs",
	"ember":  "only Ember and the user",
	"search": "only the agent search it belongs to",
	"undo":   "only undo run, as the way back of the change it recorded",
}

// formatCommand is command.list's text for one command in full.
func formatCommand(c pageapi.Command) string {
	var b strings.Builder
	kind := "an action"
	switch {
	case c.Kind == "read" && c.Watch:
		kind = "a read that --watch follows"
	case c.Kind == "read":
		kind = "a read"
	}
	fmt.Fprintf(&b, "%s: %s (%s, in %s)\n", c.Name, c.Title, kind, c.Category)
	if c.Description != "" {
		b.WriteString(c.Description + "\n")
	}
	fmt.Fprintf(&b, "Who may call it: %s.", ownerWords[c.Internal])
	if c.Confirm {
		b.WriteString(" It asks first, as before something is deleted: --yes answers.")
	}
	if c.Asks {
		b.WriteString(" From a thread or a page it can wait for the user's yes.")
	}
	b.WriteString("\n")
	if len(c.Args) > 0 {
		b.WriteString("Arguments:\n")
	}
	for _, a := range c.Args {
		b.WriteString("  " + argWords(a) + "\n")
	}
	if len(c.Result) > 0 {
		fmt.Fprintf(&b, "Fields of --json (--select): %s\n", strings.Join(c.Result, ", "))
	}
	return strings.TrimSuffix(b.String(), "\n")
}

// argWords is a line for an argument: its flag and value, then what it is.
func argWords(a pageapi.CommandArgument) string {
	flag := "--" + a.Name
	switch a.Type {
	case "bool":
	case "enum":
		flag += " " + strings.Join(a.Values, "|")
	default:
		flag += " <" + string(a.Type) + ">"
	}
	var notes []string
	if a.Positional {
		notes = append(notes, "or as a word")
	}
	if a.Required {
		notes = append(notes, "required")
	}
	if a.Repeatable {
		notes = append(notes, "several")
	}
	if a.Default != "" {
		notes = append(notes, "default "+a.Default)
	}
	if a.CommandLine {
		notes = append(notes, "command line only")
	}
	line := flag
	if len(notes) > 0 {
		line += " (" + strings.Join(notes, ", ") + ")"
	}
	if a.Description != "" {
		line += ": " + a.Description
	}
	return line
}

// formatMenu is command.list --menu's text: each plugin's display name, then its commands with
// the argument that takes the item.
func formatMenu(items []pageapi.Command) string {
	if len(items) == 0 {
		return "no plugin command is offered here"
	}
	var b strings.Builder
	for i, c := range items {
		if i == 0 || items[i-1].Plugin != c.Plugin {
			if i > 0 {
				b.WriteString("\n")
			}
			b.WriteString(c.Category + "\n")
		}
		title := c.Title
		if c.Confirm {
			title += "…"
		}
		fmt.Fprintf(&b, "  %s  %s (--%s)", c.Name, title, c.Arg)
		if c.Unavailable != "" {
			b.WriteString(": not available yet, " + c.Unavailable)
		}
		b.WriteString("\n")
	}
	return strings.TrimSuffix(b.String(), "\n")
}
