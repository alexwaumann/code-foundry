package command

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"slices"
	"strings"
	"testing"
)

// The spellings of a call. The mock reads the same table (mock/call.test.ts).
func TestCallSpellings(t *testing.T) {
	raw, err := os.ReadFile("testdata/calls.json")
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Args []struct {
			Name, Type, ID string
			Enum           []string
			Positional     bool
		}
		Calls []struct {
			Call string
			Args map[string]string
			Also []string
		}
		Unreadable []string
	}
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	types := map[string]ArgType{"string": String, "enum": Enum, "bool": Bool, "int": Int}
	var specs []ArgSpec
	for _, a := range table.Args {
		s := ArgSpec{Name: a.Name, Type: types[a.Type], Enum: a.Enum, Positional: a.Positional}
		if a.ID != "" {
			s.ID = PaneID
		}
		specs = append(specs, s)
	}
	for _, c := range table.Calls {
		if got := FormatCall("x.do", specs, c.Args); got != c.Call {
			t.Errorf("FormatCall(%v) = %q, want %q", c.Args, got, c.Call)
		}
		for _, spelled := range append(c.Also, c.Call) {
			if got, err := ParseCall(specs, spelled); err != nil || !maps.Equal(got, c.Args) {
				t.Errorf("ParseCall(%q) = %v, %v, want %v", spelled, got, err, c.Args)
			}
		}
	}
	for _, call := range table.Unreadable {
		if got, err := ParseCall(specs, call); err == nil {
			t.Errorf("ParseCall(%q) = %v, want an error", call, got)
		}
	}
	quoted := map[string]string{"title": "it's a \"name\""}
	if got, err := ParseCall(specs, FormatCall("x.do", specs, quoted)); err != nil || !maps.Equal(got, quoted) {
		t.Errorf("a value with quotes came back as %v, %v", got, err)
	}
}

func TestRowValidation(t *testing.T) {
	tests := []struct {
		name    string
		rows    []Row
		ask     []string // the command's own Ask
		wantErr string   // "" for none
	}{
		{"two directions", []Row{{Args: map[string]string{"direction": "left"}, Title: "Left"}, {Args: map[string]string{"direction": "right"}, Title: "Right"}}, nil, ""},
		{"the same twice", []Row{{Args: map[string]string{"direction": "left"}, Title: "Left"}, {Args: map[string]string{"direction": "left"}, Title: "Again"}}, nil, `row "test.thing left" declared twice`},
		{"no argument", []Row{{Title: "Thing"}}, nil, "a row gives an argument"},
		{"no title", []Row{{Args: map[string]string{"direction": "left"}}}, nil, "title is required"},
		{"an argument it has not", []Row{{Args: map[string]string{"side": "left"}, Title: "Left"}}, nil, `unknown argument "side"`},
		{"an internal argument", []Row{{Args: map[string]string{"to": "x"}, Title: "To"}}, nil, `argument "to" is internal`},
		{"no choice of it", []Row{{Args: map[string]string{"direction": "up"}, Title: "Up"}}, nil, "want one of"},
		{"a yes in other words", []Row{{Args: map[string]string{"auto": "yes"}, Title: "Auto"}}, nil, "want true or false"},
		{"asks for what it has not", []Row{{Args: map[string]string{"auto": "true"}, Title: "Auto", Ask: []string{"side"}}}, nil, `ask: unknown argument "side"`},
		{"an empty chord", []Row{{Args: map[string]string{"auto": "true"}, Title: "Auto", Keybindings: []string{""}}}, nil, "empty keybinding"},
		{"the command asks", []Row{{Args: map[string]string{"auto": "true"}, Title: "Auto"}}, []string{"direction"}, ""},
		{"the command asks for what it has not", []Row{{Args: map[string]string{"auto": "true"}, Title: "Auto"}}, []string{"side"}, `ask: unknown argument "side"`},
		{"the command asks without rows", nil, []string{"direction"}, "asks (Ask) only when it has rows"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := rowCommand(tt.rows)
			c.Ask = tt.ask
			err := NewRegistry().Register(c)
			if tt.wantErr == "" && err != nil || tt.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tt.wantErr)) {
				t.Errorf("err = %v, want %q", err, tt.wantErr)
			}
		})
	}
}

func rowCommand(rows []Row) Command {
	return valid(func(c *Command) {
		c.Rows = rows
		c.Args = []ArgSpec{
			{Name: "direction", Type: Enum, Enum: []string{"left", "right"}, Positional: true},
			{Name: "auto", Type: Bool},
			{Name: "to", Type: String, Internal: ForQuestion},
		}
	})
}

// A row lists with a title, chords and an availability of its own, and the user's chord for it is
// kept by its call.
func TestRowsAreListed(t *testing.T) {
	r := NewRegistry()
	c := rowCommand([]Row{
		{Args: map[string]string{"direction": "left"}, Title: "Left", Keybindings: []string{"cmd+l"}},
		{Args: map[string]string{"direction": "right"}, Title: "Right", Category: "Other", Keybindings: []string{"cmd+r"}, NoPalette: true,
			When: func(c Context) bool { return c.ActiveThreadID != "" }},
		{Args: map[string]string{"auto": "true"}, Title: "Auto", DynamicTitle: func(Context) string { return "Auto now" }, Ask: []string{"direction"}},
	})
	c.Keybindings, c.Description, c.Ask = []string{"cmd+t"}, "Does it.", []string{"auto"}
	if err := r.Register(c); err != nil {
		t.Fatal(err)
	}
	r.SetOverrides(Overrides{Keybindings: map[string][]string{"test.thing left": {"cmd+j"}, "test.thing right": {}}})
	calls := r.List(Context{}, true)[0].Calls
	want := []Call{
		{Call: "test.thing", Title: "Thing", Category: "Test", Keybindings: []string{"cmd+t"}, DefaultKeybindings: []string{"cmd+t"}, Ask: []string{"auto"}, Available: true},
		{Call: "test.thing left", Title: "Left", Category: "Test", Keybindings: []string{"cmd+j"}, DefaultKeybindings: []string{"cmd+l"}, Available: true},
		{Call: "test.thing right", Title: "Right", Category: "Other", DefaultKeybindings: []string{"cmd+r"}, NoPalette: true},
		{Call: "test.thing --auto", Title: "Auto now", Category: "Test", Ask: []string{"direction"}, Available: true},
	}
	if len(calls) != len(want) {
		t.Fatalf("%d calls, want %d: %+v", len(calls), len(want), calls)
	}
	for i, w := range want {
		g := calls[i]
		if g.Call != w.Call || g.Title != w.Title || g.Description != "Does it." || g.Category != w.Category || g.Available != w.Available ||
			g.NoPalette != w.NoPalette || !slices.Equal(g.Keybindings, w.Keybindings) || !slices.Equal(g.DefaultKeybindings, w.DefaultKeybindings) || !slices.Equal(g.Ask, w.Ask) {
			t.Errorf("call %d = %+v, want %+v", i, g, w)
		}
	}
	if args := calls[1].Args; !maps.Equal(args, map[string]string{"direction": "left"}) {
		t.Errorf("the row's args = %v", args)
	}
}

// A question has the title of what is about to happen: the row's.
func TestConfirmationNamesTheRow(t *testing.T) {
	c := rowCommand([]Row{{Args: map[string]string{"direction": "left"}, Title: "Left"}, {Args: map[string]string{"direction": "left", "auto": "true"}, Title: "Left by Itself"}})
	c.Confirm = "Sure?"
	r := NewRegistry()
	if err := r.Register(c); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		args map[string]string
		want string
	}{
		{nil, "Thing"},
		{map[string]string{"direction": "right"}, "Thing"},
		{map[string]string{"direction": "left"}, "Left"},
		{map[string]string{"direction": "left", "auto": "1"}, "Left by Itself"},
	} {
		_, err := r.Invoke(context.Background(), Context{}, "test.thing", tt.args)
		if asks, ok := errors.AsType[*ConfirmError](err); !ok || asks.Title != tt.want {
			t.Errorf("%v asks as %v, want the title %q", tt.args, err, tt.want)
		}
	}
}

// A name from before 1.0.0 fails with the call to make instead, and so does an argument.
func TestOldNamesSayTheNewCall(t *testing.T) {
	RenameForTest(t, map[string]string{"old.left": "test.thing left", "test.thing --side": "test.thing --direction"}, map[string]string{"old.fax": "nobody has one."})
	r := NewRegistry()
	if err := r.Register(rowCommand(nil)); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name    string
		args    map[string]string
		want    string
		unknown bool
	}{
		{"old.left", nil, "`old.left` is now `test.thing left`", true},
		{"old.fax", nil, "`old.fax` is gone: nobody has one.", true},
		{"old.never", nil, `unknown command "old.never"`, true},
		{"test.thing", map[string]string{"side": "left"}, "`test.thing --side` is now `test.thing --direction`", false},
	} {
		_, err := r.Invoke(context.Background(), Context{}, tt.name, tt.args)
		if err == nil || !strings.Contains(err.Error(), tt.want) || errors.Is(err, ErrUnknownCommand) != tt.unknown {
			t.Errorf("%s %v: %v, want %q", tt.name, tt.args, err, tt.want)
		}
	}
	if got := OldNames(); !slices.Contains(got, "old.left") || !slices.Contains(got, "old.fax") {
		t.Errorf("OldNames() = %v", got)
	}
}
