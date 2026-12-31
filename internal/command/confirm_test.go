package command

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
)

func TestConfirmValidation(t *testing.T) {
	tests := []struct {
		name    string
		confirm string
		wantErr string
	}{
		{"no placeholders", "Really?", ""},
		{"known arg", "Remove {path}?", ""},
		{"kebab arg", "Delete {delete-branch}?", ""},
		{"unknown arg", "Remove {where}?", `confirm template names unknown arg "where"`},
		{"braces that are not placeholders", "Remove {Path} {}?", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := NewRegistry()
			err := r.Register(valid(func(c *Command) {
				c.Args = []ArgSpec{{Name: "path", Type: Path}, {Name: "delete-branch", Type: Bool}}
				c.Confirm = tt.confirm
			}))
			if tt.wantErr == "" && err != nil {
				t.Fatalf("err = %v", err)
			}
			if tt.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tt.wantErr)) {
				t.Fatalf("err = %v, want containing %q", err, tt.wantErr)
			}
		})
	}
}

func TestInvokeConfirm(t *testing.T) {
	ran := 0
	r := NewRegistry()
	if err := r.Register(Command{
		Name: "worktree.delete", Title: "Remove Worktree", Category: "Project",
		Args: []ArgSpec{
			{Name: "path", Type: Path, Required: true, Context: ContextWorktree},
			{Name: "force", Type: Bool},
			{Name: "note", Type: String},
		},
		Confirm: "Remove {path} (force={force}, note={note})?",
		Run: func(context.Context, Context, Args) (Result, error) {
			ran++
			return Result{Message: "removed"}, nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name    string
		ctx     Context
		args    map[string]string
		opts    []InvokeOption
		wantMsg string // confirm message; "" means it ran
		wantErr error
	}{
		{name: "unconfirmed renders args and context defaults", ctx: Context{ActiveWorktreePath: "/wt/a"},
			wantMsg: "Remove /wt/a (force=false, note=(none))?"},
		{name: "explicit args", args: map[string]string{"path": "/wt/b", "force": "true", "note": "bye"},
			wantMsg: "Remove /wt/b (force=true, note=bye)?"},
		{name: "confirmed(false) is unconfirmed", args: map[string]string{"path": "/wt/b"}, opts: []InvokeOption{Confirmed(false)},
			wantMsg: "Remove /wt/b (force=false, note=(none))?"},
		{name: "confirmed runs", args: map[string]string{"path": "/wt/b"}, opts: []InvokeOption{Confirmed(true)}},
		// Missing args are reported before asking, so the user is never asked twice.
		{name: "missing required before confirm", wantErr: ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			before := ran
			_, err := r.Invoke(context.Background(), tt.ctx, "worktree.delete", tt.args, tt.opts...)
			switch {
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
			case tt.wantMsg != "":
				var ce *ConfirmError
				if !errors.As(err, &ce) || !errors.Is(err, ErrNeedsConfirmation) {
					t.Fatalf("err = %v, want *ConfirmError", err)
				}
				if ce.Message != tt.wantMsg || ce.Command != "worktree.delete" || ce.Title != "Remove Worktree" {
					t.Fatalf("confirm = %+v, want message %q", ce, tt.wantMsg)
				}
				if ran != before {
					t.Fatal("Run was called without confirmation")
				}
			default:
				if err != nil || ran != before+1 {
					t.Fatalf("err = %v, ran %d times", err, ran-before)
				}
			}
		})
	}
}

func TestOverrides(t *testing.T) {
	r := NewRegistry()
	if err := r.RegisterAll(
		valid(func(c *Command) {
			c.Name, c.Keybindings = "thread.new", []string{"cmd+n"}
			c.Args = []ArgSpec{
				{Name: "model", Type: Enum, Enum: []string{"opus", "sonnet"}},
				{Name: "name", Type: String, Required: true},
			}
			c.Run = func(_ context.Context, _ Context, a Args) (Result, error) {
				return Result{Message: "model=" + a.String("model")}, nil
			}
		}),
		valid(func(c *Command) { c.Name, c.Keybindings = "terminal.new", []string{"cmd+t"} }),
	); err != nil {
		t.Fatal(err)
	}
	r.SetOverrides(Overrides{
		Keybindings: map[string][]string{"thread.new": {"cmd+shift+n"}, "terminal.new": {}},
		ArgDefaults: map[string]map[string]string{"thread.new": {"model": "sonnet", "name": "ignored-required"}},
	})
	listed := map[string]Command{}
	for _, l := range r.List(Context{}, true) {
		listed[l.Name] = l.Command
	}
	if kb := listed["thread.new"].Keybindings; !slices.Equal(kb, []string{"cmd+shift+n"}) {
		t.Errorf("thread.new keybindings = %v", kb)
	}
	if kb := listed["terminal.new"].Keybindings; len(kb) != 0 {
		t.Errorf("terminal.new keybindings = %v, want unbound", kb)
	}
	if d := listed["thread.new"].Args[0].Default; d != "sonnet" {
		t.Errorf("model default = %q", d)
	}
	if d := listed["thread.new"].Args[1].Default; d != "" {
		t.Errorf("required arg got default %q", d)
	}
	res, err := r.Invoke(context.Background(), Context{}, "thread.new", map[string]string{"name": "x"})
	if err != nil || res.Message != "model=sonnet" {
		t.Fatalf("invoke = %q, %v", res.Message, err)
	}
	// An override that does not parse for the arg is ignored.
	r.SetOverrides(Overrides{ArgDefaults: map[string]map[string]string{"thread.new": {"model": "gpt"}}})
	res, err = r.Invoke(context.Background(), Context{}, "thread.new", map[string]string{"name": "x"})
	if err != nil || res.Message != "model=" {
		t.Fatalf("invoke with bad override = %q, %v", res.Message, err)
	}
	// The registered command is unchanged.
	if c, _ := r.Get("terminal.new"); !slices.Equal(c.Keybindings, []string{"cmd+t"}) {
		t.Errorf("terminal.new after reset = %v", c.Keybindings)
	}
}

// ConfirmIf decides per call whether Confirm applies; DynamicConfirm returning no question keeps
// the static one (it never means "no confirmation": pr.merge, app.restart and worktree.cleanup
// fall back on it).
func TestInvokeConfirmIf(t *testing.T) {
	tests := []struct {
		name      string
		confirmIf func(context.Context, Context, Args) bool
		dynamic   string
		opts      []InvokeOption
		wantMsg   string // confirm message; "" means it ran
	}{
		{name: "ConfirmIf false runs unconfirmed", confirmIf: func(context.Context, Context, Args) bool { return false }},
		{name: "ConfirmIf true asks with the dynamic message", confirmIf: func(_ context.Context, _ Context, a Args) bool { return a.Bool("hot") },
			dynamic: "Hot, sure?", wantMsg: "Hot, sure?"},
		{name: "ConfirmIf true, confirmed runs", confirmIf: func(context.Context, Context, Args) bool { return true },
			opts: []InvokeOption{Confirmed(true)}},
		{name: "no ConfirmIf and an empty dynamic message keeps the static one", wantMsg: "Archive s1?"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ran := false
			r := NewRegistry()
			if err := r.Register(Command{
				Name: "thread.archive", Title: "Archive", Category: "Thread",
				Args:      []ArgSpec{{Name: "id", Type: String}, {Name: "hot", Type: Bool}},
				Confirm:   "Archive {id}?",
				ConfirmIf: tt.confirmIf,
				DynamicConfirm: func(context.Context, Context, Args) (string, string) {
					return tt.dynamic, ""
				},
				Run: func(context.Context, Context, Args) (Result, error) {
					ran = true
					return Result{}, nil
				},
			}); err != nil {
				t.Fatal(err)
			}
			_, err := r.Invoke(context.Background(), Context{}, "thread.archive", map[string]string{"id": "s1", "hot": "true"}, tt.opts...)
			if tt.wantMsg == "" {
				if err != nil || !ran {
					t.Fatalf("err = %v, ran = %v; want it to run", err, ran)
				}
				return
			}
			var ce *ConfirmError
			if !errors.As(err, &ce) || ce.Message != tt.wantMsg || ran {
				t.Fatalf("err = %v, ran = %v; want confirm %q", err, ran, tt.wantMsg)
			}
		})
	}
}

// The question is Confirm alone and the text under it ConfirmDetail, each a template; a
// DynamicConfirm with a question replaces both, its detail too when it gives none.
func TestConfirmDetail(t *testing.T) {
	tests := []struct {
		name                string
		dynamic             [2]string
		wantMsg, wantDetail string
	}{
		{name: "the templates", wantMsg: "Remove “s1”?", wantDetail: "Its conversation in s1 is deleted."},
		{name: "a dynamic question and detail", dynamic: [2]string{"Remove 2 threads?", "Their conversations are deleted."}, wantMsg: "Remove 2 threads?", wantDetail: "Their conversations are deleted."},
		{name: "a dynamic question alone has no detail", dynamic: [2]string{"Remove 2 threads?", ""}, wantMsg: "Remove 2 threads?"},
		{name: "a dynamic detail alone keeps the templates", dynamic: [2]string{"", "Ignored."}, wantMsg: "Remove “s1”?", wantDetail: "Its conversation in s1 is deleted."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := NewRegistry()
			if err := r.Register(Command{
				Name: "thread.remove", Title: "Remove", Category: "Thread",
				Args:          []ArgSpec{{Name: "id", Type: String}},
				Confirm:       "Remove “{id}”?",
				ConfirmDetail: "Its conversation in {id} is deleted.",
				DynamicConfirm: func(context.Context, Context, Args) (string, string) {
					return tt.dynamic[0], tt.dynamic[1]
				},
				Run: func(context.Context, Context, Args) (Result, error) { return Result{}, nil },
			}); err != nil {
				t.Fatal(err)
			}
			_, err := r.Invoke(t.Context(), Context{}, "thread.remove", map[string]string{"id": "s1"})
			var ce *ConfirmError
			if !errors.As(err, &ce) || ce.Message != tt.wantMsg || ce.Detail != tt.wantDetail {
				t.Fatalf("err = %#v; want %q and %q", err, tt.wantMsg, tt.wantDetail)
			}
			if want := strings.TrimSuffix(tt.wantMsg+"\n"+tt.wantDetail, "\n"); ce.Text() != want || ce.Error() != want {
				t.Errorf("Text() = %q; want %q", ce.Text(), want)
			}
		})
	}
}

func TestRegisterChecksConfirmDetail(t *testing.T) {
	for name, c := range map[string]Command{
		"without Confirm": {ConfirmDetail: "It goes."},
		"an unknown arg":  {Confirm: "Remove it?", ConfirmDetail: "{what} goes."},
	} {
		c.Name, c.Title, c.Category = "x.remove", "Remove", "X"
		c.Run = func(context.Context, Context, Args) (Result, error) { return Result{}, nil }
		if err := NewRegistry().Register(c); err == nil {
			t.Errorf("%s: registered", name)
		}
	}
}
