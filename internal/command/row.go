package command

import (
	"errors"
	"fmt"
	"maps"
	"slices"
)

// Row is one more call of a command that a key, a palette row or a menu makes: the command
// with these arguments, under a title of its own ("Focus Pane Left" is `pane.focus left`).
//
// A command's own Title, Keybindings, NoPalette and NoKeybinding are those of the call without
// arguments. Where that call means nothing, the command has NoPalette and NoKeybinding, and
// only its rows are offered.
//
// The palette asks for the required arguments that a call does not give, and, for a command
// without Rows, for its optional enums. A command with Rows asks for an optional argument only
// where a row's Ask, or for the call without arguments the command's own Ask, names it: its
// enums are mostly what its rows choose.
type Row struct {
	// Args are what the row gives, as they travel ("true", "left"). A row without any is the
	// command itself, which has its own title.
	Args map[string]string
	// Title is the palette title. DynamicTitle, when set and non-empty, replaces it in List.
	Title        string
	DynamicTitle func(Context) string
	// Description and Category are the command's when empty.
	Description, Category string
	// Keybindings, KeybindingsYield, NoKeybinding and NoPalette are as those of a Command.
	Keybindings                               []string
	KeybindingsYield, NoKeybinding, NoPalette bool
	// Ask names arguments that the user is asked for when a key or the palette runs the row. A
	// value that the row gives for one is the choice that is highlighted.
	Ask []string
	// When, when set, is whether the row is offered, where the command itself is available. The
	// call runs either way: only the command's When refuses it.
	When func(Context) bool

	// call is the row as a person writes it (Registry.Register fills it in).
	call string
}

// Call is the row as a person writes it, "pane.focus left": how a keybinding names it in
// settings.toml, and a menu or a button in the app.
func (r Row) Call() string { return r.call }

// Call is one of the calls of a listed command that a key, the palette or a menu can make: the
// command without arguments, or one of its Rows.
type Call struct {
	// Call is how a person writes it: "tab.close", "pane.focus left".
	Call                         string
	Args                         map[string]string
	Title, Description, Category string
	// Keybindings are the effective chords, DefaultKeybindings those before the user's
	// overrides (Listed.DefaultKeybindings).
	Keybindings, DefaultKeybindings           []string
	KeybindingsYield, NoKeybinding, NoPalette bool
	Ask                                       []string
	Available                                 bool
}

// callsOf are c's calls as uctx sees them, the command itself first and then its rows as they
// are declared. eff is c with the overrides applied.
func callsOf(c *Command, eff Command, uctx Context, title string, avail bool) []Call {
	out := make([]Call, 0, 1+len(c.Rows))
	out = append(out, Call{
		Call: c.Name, Title: title, Description: c.Description, Category: c.Category,
		Keybindings: eff.Keybindings, DefaultKeybindings: slices.Clone(c.Keybindings),
		KeybindingsYield: c.KeybindingsYield, NoKeybinding: c.NoKeybinding, NoPalette: c.NoPalette, Ask: slices.Clone(c.Ask),
		Available: avail && (c.CallWhen == nil || c.CallWhen(uctx)),
	})
	for i, r := range eff.Rows {
		title := r.Title
		if r.DynamicTitle != nil {
			title = orDefault(r.DynamicTitle(uctx), title)
		}
		out = append(out, Call{
			Call: r.call, Args: maps.Clone(r.Args), Title: title,
			Description: orDefault(r.Description, c.Description), Category: orDefault(r.Category, c.Category),
			Keybindings: r.Keybindings, DefaultKeybindings: slices.Clone(c.Rows[i].Keybindings),
			KeybindingsYield: r.KeybindingsYield, NoKeybinding: r.NoKeybinding, NoPalette: r.NoPalette, Ask: slices.Clone(r.Ask),
			Available: avail && (r.When == nil || r.When(uctx)),
		})
	}
	return out
}

func orDefault(v, def string) string {
	if v == "" {
		return def
	}
	return v
}

// ownRows is c's rows in copies of their own, each with its call.
func (c *Command) ownRows() []Row {
	if len(c.Rows) == 0 {
		return nil
	}
	rows := slices.Clone(c.Rows)
	for i, r := range rows {
		rows[i].Args = maps.Clone(r.Args)
		rows[i].Keybindings = slices.Clone(r.Keybindings)
		rows[i].call = FormatCall(c.Name, c.Args, r.Args)
	}
	return rows
}

// validateRows checks the shape of c's rows, and of what the command itself asks.
func (c *Command) validateRows() error {
	if len(c.Ask) > 0 && len(c.Rows) == 0 {
		return errors.New("a command asks (Ask) only when it has rows: one without asks for its optional enums by itself")
	}
	for _, name := range c.Ask {
		if _, err := c.rowArg(name); err != nil {
			return fmt.Errorf("ask: %w", err)
		}
	}
	seen := map[string]bool{}
	for _, r := range c.Rows {
		call := FormatCall(c.Name, c.Args, r.Args)
		if err := c.validateRow(r); err != nil {
			return fmt.Errorf("row %q: %w", call, err)
		}
		if seen[call] {
			return fmt.Errorf("row %q declared twice", call)
		}
		seen[call] = true
	}
	return nil
}

// rowArg is the spec of the argument name that a row gives or asks for.
func (c *Command) rowArg(name string) (ArgSpec, error) {
	i := slices.IndexFunc(c.Args, func(a ArgSpec) bool { return a.Name == name })
	if i < 0 {
		return ArgSpec{}, fmt.Errorf("unknown argument %q", name)
	}
	if c.Args[i].Internal != Public {
		return ArgSpec{}, fmt.Errorf("argument %q is internal, so nobody could write the call", name)
	}
	return c.Args[i], nil
}

func (c *Command) validateRow(r Row) error {
	spec := c.rowArg
	if len(r.Args) == 0 {
		return errors.New("a row gives an argument; the call without any is the command itself")
	}
	if r.Title == "" {
		return errors.New("title is required")
	}
	for _, name := range slices.Sorted(maps.Keys(r.Args)) {
		s, err := spec(name)
		if err != nil {
			return err
		}
		if err := s.canonical(r.Args[name]); err != nil {
			return fmt.Errorf("argument %q: %w", name, err)
		}
	}
	for _, name := range r.Ask {
		if _, err := spec(name); err != nil {
			return fmt.Errorf("ask: %w", err)
		}
	}
	if slices.Contains(r.Keybindings, "") {
		return errors.New("empty keybinding")
	}
	if r.NoKeybinding && len(r.Keybindings) > 0 {
		return errors.New("NoKeybinding with default keybindings")
	}
	return nil
}

// canonical reports whether v is a value of the argument as a row or a written call holds it: a
// yes or no is "true" or "false", so that one call has one spelling. The choices of an enum that
// are listed when asked are not known here.
func (s ArgSpec) canonical(v string) error {
	if v == "" {
		return errors.New("empty value")
	}
	if s.Type == Bool && v != "true" && v != "false" {
		return fmt.Errorf("want true or false, got %q", v)
	}
	if s.EnumFunc != nil {
		return nil
	}
	_, err := s.parse(v)
	return err
}

// titleFor is the title of a call with args: that of the row that says most about it, else the
// command's. A question names what is about to happen by it.
func (c *Command) titleFor(args Args) string {
	title, most := c.Title, 0
	for _, r := range c.Rows {
		if len(r.Args) > most && c.rowMatches(r, args) {
			title, most = r.Title, len(r.Args)
		}
	}
	return title
}

func (c *Command) rowMatches(r Row, args Args) bool {
	for _, s := range c.Args {
		want, ok := r.Args[s.Name]
		if !ok {
			continue
		}
		if v, err := s.parse(want); err != nil || !args.Given(s.Name) || args.vals[s.Name] != v {
			return false
		}
	}
	return true
}
