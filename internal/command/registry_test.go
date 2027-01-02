package command

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func okRun(context.Context, Context, Args) (Result, error) { return Result{Message: "ok"}, nil }

func valid(mod func(*Command)) Command {
	c := Command{Name: "test.thing", Title: "Thing", Category: "Test", Run: okRun}
	if mod != nil {
		mod(&c)
	}
	return c
}

func TestRegisterValidation(t *testing.T) {
	tests := []struct {
		name    string
		cmd     Command
		wantErr string // substring; "" means success
	}{
		{"valid", valid(nil), ""},
		{"three segments", valid(func(c *Command) { c.Name = "worktree.new" }), ""},
		{"digits after first char", valid(func(c *Command) { c.Name = "a.b2c" }), ""},
		{"single segment", valid(func(c *Command) { c.Name = "thing" }), "name must match"},
		{"uppercase", valid(func(c *Command) { c.Name = "Test.thing" }), "name must match"},
		{"kebab segment", valid(func(c *Command) { c.Name = "test.new-thing" }), ""},
		{"hyphen in first segment", valid(func(c *Command) { c.Name = "my-test.thing" }), "name must match"},
		{"segment starts with hyphen", valid(func(c *Command) { c.Name = "test.-thing" }), "name must match"},
		{"double hyphen", valid(func(c *Command) { c.Name = "test.new--thing" }), "name must match"},
		{"trailing hyphen", valid(func(c *Command) { c.Name = "test.thing-" }), "name must match"},
		{"default to cwd on a path", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "cwd", Type: Path, DefaultToCwd: true}} }), ""},
		{"default to cwd on a string", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "cwd", Type: String, DefaultToCwd: true}} }), "only a path or project arg"},
		{"default to cwd on a project", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "project", Type: String, ID: ProjectID, DefaultToCwd: true}}
		}), ""},
		{"default to the thread env on a string", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "by", Type: String, DefaultToThreadEnv: true}} }), ""},
		{"default to the thread env on a path", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "by", Type: Path, DefaultToThreadEnv: true}} }), "only a string arg"},
		{"a thread env that gives way to another arg", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "project", Type: String}, {Name: "by", Type: String, DefaultToThreadEnv: true, ThreadEnvUnless: []string{"project"}}}
		}), ""},
		{"giving way with no thread env", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "project", Type: String}, {Name: "by", Type: String, ThreadEnvUnless: []string{"project"}}}
		}), "ThreadEnvUnless is for an arg that defaults"},
		{"giving way to an arg the command lacks", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "by", Type: String, DefaultToThreadEnv: true, ThreadEnvUnless: []string{"project"}}}
		}), `gives way to "project", which is no other arg`},
		{"default to the thread env with a context", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "by", Type: String, Context: ContextThread, DefaultToThreadEnv: true}}
		}), "only a string arg"},
		{"file or stdin on a string", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "data", Type: String, FileOrStdin: true}} }), ""},
		{"an optional arg that allows an empty value", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "data", Type: String, AllowEmpty: true}} }), "only a required string arg"},
		{"file or stdin on a bool", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "data", Type: Bool, FileOrStdin: true}} }), "only a string arg"},
		{"segment starts with digit", valid(func(c *Command) { c.Name = "test.2d" }), "name must match"},
		{"trailing dot", valid(func(c *Command) { c.Name = "test." }), "name must match"},
		{"empty", valid(func(c *Command) { c.Name = "" }), "name must match"},
		{"no title", valid(func(c *Command) { c.Title = "" }), "title is required"},
		{"no category", valid(func(c *Command) { c.Category = "" }), "category is required"},
		{"no run", valid(func(c *Command) { c.Run = nil }), "Run is required"},
		{"empty keybinding", valid(func(c *Command) { c.Keybindings = []string{""} }), "empty keybinding"},
		{"no keybinding with a default", valid(func(c *Command) { c.NoKeybinding = true; c.Keybindings = []string{"cmd+y"} }), "NoKeybinding with default keybindings"},
		{"arg ok", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "delete-branch", Type: Bool}} }), ""},
		{"arg bad name", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "Bad_Name", Type: String}} }), "name must match"},
		{"arg reserved", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "json", Type: Bool}} }), "reserved"},
		{"arg reserved context", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "context-project", Type: String}} }), "reserved"},
		{"arg no type", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x"}} }), "unknown type"},
		{"arg duplicate", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x", Type: String}, {Name: "x", Type: Int}} }), "declared twice"},
		{"repeatable positional not last", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "x", Type: Path, Positional: true, Repeatable: true}, {Name: "y", Type: String, Positional: true}}
		}), "every word left"},
		{"rest not positional", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x", Type: String, Rest: true}} }), "rest of the words"},
		{"rest not a string", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x", Type: Int, Positional: true, Rest: true}} }), "rest of the words"},
		{"rest before a positional", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "x", Type: String, Positional: true, Rest: true}, {Name: "y", Type: String, Positional: true}}
		}), "not the last positional"},
		{"enum without values", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x", Type: Enum}} }), "needs values"},
		{"values on non-enum", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x", Type: String, Enum: []string{"a"}}} }), "non-enum"},
		{"enum listed by a function", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "x", Type: Enum, EnumFunc: func() []string { return nil }}}
		}), ""},
		{"enum function and values", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "x", Type: Enum, Enum: []string{"a"}, EnumFunc: func() []string { return nil }}}
		}), "both values and a function"},
		{"enum function on non-enum", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "x", Type: String, EnumFunc: func() []string { return nil }}}
		}), "non-enum"},
		{"enum function with a default", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "x", Type: Enum, Default: "a", EnumFunc: func() []string { return []string{"a"} }}}
		}), "cannot have a default"},
		{"required with default", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x", Type: String, Required: true, Default: "a"}} }), "cannot have a default"},
		{"bad int default", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x", Type: Int, Default: "ten"}} }), "default: want an integer"},
		{"bad enum default", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x", Type: Enum, Enum: []string{"a"}, Default: "b"}} }), "default: want one of"},
		{"relative path default", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x", Type: Path, Default: "rel"}} }), "absolute"},
		{"context on bool", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "x", Type: Bool, Context: ContextProject}} }), "string or path"},
		{"bind confirm", valid(func(c *Command) {
			c.Confirm, c.BindConfirm, c.Args = "Sure?", "d", []ArgSpec{{Name: "d", Type: String, Internal: ForQuestion}}
		}), ""},
		{"bind confirm without confirm", valid(func(c *Command) {
			c.BindConfirm, c.Args = "d", []ArgSpec{{Name: "d", Type: String, Internal: ForQuestion}}
		}), "BindConfirm"},
		{"bind confirm to no arg", valid(func(c *Command) { c.Confirm, c.BindConfirm = "Sure?", "d" }), "BindConfirm"},
		{"bind confirm to a caller's arg", valid(func(c *Command) {
			c.Confirm, c.BindConfirm, c.Args = "Sure?", "d", []ArgSpec{{Name: "d", Type: String}}
		}), "BindConfirm"},
		{"an internal bool for a question", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "d", Type: Bool, Internal: ForQuestion}} }), "a string"},
		{"an internal positional", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "d", Type: String, Internal: ForWindow, Positional: true}} }), "no place"},
		{"a public command that requires an internal arg", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "d", Type: String, Internal: ForWindow, Required: true}} }), "nobody but the app"},
		{"an internal command that requires an internal arg", valid(func(c *Command) {
			c.Internal, c.Args = ForWindow, []ArgSpec{{Name: "d", Type: String, Internal: ForWindow, Required: true}}
		}), ""},
		{"a command for a question", valid(func(c *Command) { c.Internal = ForQuestion }), "cannot be internal"},
		{"an arg for the search", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "d", Type: String, Internal: ForSearch}} }), "cannot be internal"},
		{"a picked arg in the context", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "project", Type: String, Context: ContextProject, Pick: PickProject}}
		}), ""},
		{"a picked arg without a context", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "project", Type: String, Pick: PickProject}} }), "context-bound"},
		{"a picked value without a context", valid(func(c *Command) { c.Args = []ArgSpec{{Name: "undo", Type: String, Pick: PickUndo}} }), ""},
		{"a picked value in the context", valid(func(c *Command) {
			c.Args = []ArgSpec{{Name: "undo", Type: String, Context: ContextProject, Pick: PickUndo}}
		}), "has no context"},
		{"confirm tone success", valid(func(c *Command) { c.Confirm, c.ConfirmTone = "Sure?", ConfirmToneSuccess }), ""},
		{"confirm tone without confirm", valid(func(c *Command) { c.ConfirmTone = ConfirmToneSuccess }), "ConfirmTone"},
		{"confirm tone unknown", valid(func(c *Command) { c.Confirm, c.ConfirmTone = "Sure?", "danger" }), "ConfirmTone"},
		{"confirm bind without bind confirm", valid(func(c *Command) {
			c.Confirm, c.ConfirmBind = "Sure?", func(context.Context, Context, Args, string) string { return "" }
		}), "ConfirmBind"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := NewRegistry().Register(tt.cmd)
			if tt.wantErr == "" {
				if err != nil {
					t.Fatalf("err = %v, want nil", err)
				}
				return
			}
			if !errors.Is(err, ErrInvalidCommand) || !strings.Contains(err.Error(), tt.wantErr) {
				t.Fatalf("err = %v, want ErrInvalidCommand containing %q", err, tt.wantErr)
			}
		})
	}
}

func TestRegisterDuplicate(t *testing.T) {
	r := NewRegistry()
	if err := r.Register(valid(nil)); err != nil {
		t.Fatal(err)
	}
	if err := r.Register(valid(nil)); !errors.Is(err, ErrDuplicate) {
		t.Fatalf("err = %v, want ErrDuplicate", err)
	}
	err := r.RegisterAll(valid(func(c *Command) { c.Name = "test.other" }), valid(nil), valid(func(c *Command) { c.Title = "" }))
	if !errors.Is(err, ErrDuplicate) || !errors.Is(err, ErrInvalidCommand) {
		t.Fatalf("RegisterAll err = %v, want both errors joined", err)
	}
	if _, ok := r.Get("test.other"); !ok {
		t.Fatal("valid command in a failing RegisterAll was not registered")
	}
}

func TestListOrderAndAvailability(t *testing.T) {
	r := NewRegistry()
	needsTerminal := func(c Context) bool { return c.ActiveTerminalID != "" }
	err := r.RegisterAll(
		valid(func(c *Command) { c.Name, c.Category, c.Title = "b.two", "B", "Zeta" }),
		valid(func(c *Command) { c.Name, c.Category, c.Title = "b.one", "B", "Alpha" }),
		valid(func(c *Command) { c.Name, c.Category, c.Title, c.When = "a.kill", "A", "Kill", needsTerminal }),
		valid(func(c *Command) { c.Name, c.Category, c.Title = "a.same", "A", "Same" }),
		valid(func(c *Command) { c.Name, c.Category, c.Title = "a.alsosame", "A", "Same" }),
	)
	if err != nil {
		t.Fatal(err)
	}
	names := func(ls []Listed) (out []string) {
		for _, l := range ls {
			n := l.Name
			if !l.Available {
				n += "(off)"
			}
			out = append(out, n)
		}
		return out
	}
	tests := []struct {
		name string
		ctx  Context
		all  bool
		want []string
	}{
		{"available only, no context", Context{}, false, []string{"a.alsosame", "a.same", "b.one", "b.two"}},
		{"include unavailable", Context{}, true, []string{"a.kill(off)", "a.alsosame", "a.same", "b.one", "b.two"}},
		{"terminal context", Context{ActiveTerminalID: "t1"}, false, []string{"a.kill", "a.alsosame", "a.same", "b.one", "b.two"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := names(r.List(tt.ctx, tt.all)); !slices.Equal(got, tt.want) {
				t.Fatalf("List = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestInvoke(t *testing.T) {
	type seen struct {
		ctx  Context
		args Args
	}
	var got seen
	r := NewRegistry()
	err := r.Register(Command{
		Name: "demo.kill", Title: "Kill", Category: "Terminal",
		Args: []ArgSpec{
			{Name: "id", Type: String, Required: true, Context: ContextTerminal},
			{Name: "signal", Type: Enum, Enum: []string{"hup", "kill"}, Default: "hup"},
			{Name: "grace", Type: Int},
			{Name: "force", Type: Bool},
		},
		When: func(c Context) bool { return c.ActiveTerminalID != "" },
		Run: func(_ context.Context, c Context, a Args) (Result, error) {
			got = seen{c, a}
			return Result{Message: "killed " + a.String("id")}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name    string
		cmd     string
		ctx     Context
		args    map[string]string
		wantErr error
		wantMsg string // error substring or result message
		check   func(t *testing.T, s seen)
	}{
		{name: "unknown", cmd: "terminal.nope", wantErr: ErrUnknownCommand, wantMsg: `unknown command "terminal.nope"`},
		{name: "unavailable", cmd: "demo.kill", ctx: Context{Window: true, ActiveView: "pullrequests"}, wantErr: ErrNotApplicable, wantMsg: "demo.kill: not available in this context"},
		// From the CLI (no view) a missing context-bound arg is the reason given.
		{name: "missing context arg", cmd: "demo.kill", wantErr: ErrInvalidArgs, wantMsg: "demo.kill: missing --id (default: the active terminal; there is none)"},
		{name: "context supplies id", cmd: "demo.kill", ctx: Context{ActiveTerminalID: "t1"}, wantMsg: "killed t1",
			check: func(t *testing.T, s seen) {
				if s.args.String("signal") != "hup" || s.args.Has("grace") || s.args.Bool("force") {
					t.Errorf("defaults: signal=%q has(grace)=%v force=%v", s.args.String("signal"), s.args.Has("grace"), s.args.Bool("force"))
				}
			}},
		{name: "explicit id stands in for context", cmd: "demo.kill", args: map[string]string{"id": "t2"}, wantMsg: "killed t2",
			check: func(t *testing.T, s seen) {
				if s.ctx.ActiveTerminalID != "t2" {
					t.Errorf("Run ctx terminal = %q, want t2", s.ctx.ActiveTerminalID)
				}
			}},
		{name: "explicit id beats context", cmd: "demo.kill", ctx: Context{ActiveTerminalID: "t1"}, args: map[string]string{"id": "t2"}, wantMsg: "killed t2"},
		{name: "typed args", cmd: "demo.kill", args: map[string]string{"id": "t", "signal": "kill", "grace": "5", "force": "true"}, wantMsg: "killed t",
			check: func(t *testing.T, s seen) {
				if s.args.String("signal") != "kill" || s.args.Int("grace") != 5 || !s.args.Bool("force") {
					t.Errorf("args = %+v", s.args)
				}
			}},
		{name: "empty string is absent", cmd: "demo.kill", ctx: Context{ActiveTerminalID: "t1"}, args: map[string]string{"id": "", "grace": ""}, wantMsg: "killed t1"},
		{name: "unknown arg", cmd: "demo.kill", args: map[string]string{"id": "t", "bogus": "1"}, wantErr: ErrInvalidArgs, wantMsg: `unknown argument "bogus"`},
		{name: "bad int", cmd: "demo.kill", args: map[string]string{"id": "t", "grace": "soon"}, wantErr: ErrInvalidArgs, wantMsg: `argument "grace": want an integer, got "soon"`},
		{name: "bad bool", cmd: "demo.kill", args: map[string]string{"id": "t", "force": "yes"}, wantErr: ErrInvalidArgs, wantMsg: "want true or false"},
		{name: "bad enum", cmd: "demo.kill", args: map[string]string{"id": "t", "signal": "term"}, wantErr: ErrInvalidArgs, wantMsg: "want one of hup, kill"},
		// Arg syntax is checked before availability, so a typo is reported as such.
		{name: "bad arg before availability", cmd: "demo.kill", args: map[string]string{"grace": "x"}, wantErr: ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got = seen{}
			res, err := r.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args)
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if err != nil {
				if !strings.Contains(err.Error(), tt.wantMsg) {
					t.Fatalf("err = %q, want containing %q", err, tt.wantMsg)
				}
				return
			}
			if res.Message != tt.wantMsg {
				t.Fatalf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			if tt.check != nil {
				tt.check(t, got)
			}
		})
	}
}

// A command gives the JSON that it declares, or none.
func TestInvokeHoldsJSONToItsDeclaration(t *testing.T) {
	type thing struct{ Name string }
	for name, tt := range map[string]struct {
		declared reflect.Type
		gives    any
		ok       bool
	}{
		"as declared":    {reflect.TypeFor[thing](), thing{}, true},
		"none this time": {reflect.TypeFor[thing](), nil, true},
		"another":        {reflect.TypeFor[thing](), map[string]string{}, false},
		"none declared":  {NoJSON, thing{}, false},
		"no declaration": {nil, thing{}, true},
	} {
		t.Run(name, func(t *testing.T) {
			r := NewRegistry()
			if err := r.Register(valid(func(c *Command) {
				c.JSON = tt.declared
				c.Run = func(context.Context, Context, Args) (Result, error) { return Result{JSON: tt.gives}, nil }
			})); err != nil {
				t.Fatal(err)
			}
			if _, err := r.Invoke(t.Context(), Context{}, valid(nil).Name, nil); (err == nil) != tt.ok {
				t.Errorf("err = %v", err)
			}
		})
	}
}

func TestInvokeRequiredWithoutContext(t *testing.T) {
	r := NewRegistry()
	if err := r.Register(valid(func(c *Command) {
		c.Args = []ArgSpec{{Name: "path", Type: Path, Required: true}}
	})); err != nil {
		t.Fatal(err)
	}
	_, err := r.Invoke(context.Background(), Context{}, "test.thing", nil)
	var ae *ArgError
	if !errors.As(err, &ae) || ae.Arg != "path" || err.Error() != `test.thing: missing required argument "path"` {
		t.Fatalf("err = %v, want missing required path", err)
	}
}

// An EnumFunc arg lists its values again at every List, Get and Invoke.
func TestEnumFunc(t *testing.T) {
	values := []string{"a"}
	r := NewRegistry()
	err := r.Register(valid(func(c *Command) {
		c.Args = []ArgSpec{{Name: "x", Type: Enum, Positional: true, EnumFunc: func() []string { return values }}}
		c.Run = func(_ context.Context, _ Context, a Args) (Result, error) { return Result{Message: a.String("x")}, nil }
	}))
	if err != nil {
		t.Fatal(err)
	}
	enum := func() []string {
		c, _ := r.Get("test.thing")
		return c.Args[0].Enum
	}
	if got := enum(); !slices.Equal(got, []string{"a"}) {
		t.Fatalf("Get enum = %v", got)
	}
	if _, err := r.Invoke(context.Background(), Context{}, "test.thing", map[string]string{"x": "b"}); !errors.Is(err, ErrInvalidArgs) {
		t.Fatalf("Invoke(b) = %v, want invalid", err)
	}
	values = []string{"a", "b"}
	if got := r.List(Context{}, true)[0].Args[0].Enum; !slices.Equal(got, values) {
		t.Errorf("List enum = %v", got)
	}
	if res, err := r.Invoke(context.Background(), Context{}, "test.thing", map[string]string{"x": "b"}); err != nil || res.Message != "b" {
		t.Fatalf("Invoke(b) = %+v, %v", res, err)
	}
	// The registered spec is not written to.
	got := enum()
	got[0] = "z"
	if enum()[0] != "a" {
		t.Error("Get shares the values")
	}
}
