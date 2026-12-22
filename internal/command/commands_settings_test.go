package command_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/settings/settingstest"
)

func newSettingsRegistry(t *testing.T) (*command.Registry, *commandtest.Emitter, *settingstest.Fake, *[]string) {
	t.Helper()
	store, err := settingstest.New(context.Background(), t.TempDir(), nil, []settings.CommandInfo{
		{Name: "thread.new", Title: "New Thread", Category: "Thread", Keybindings: []string{"cmd+n"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	var revealed []string
	reg := newRegistry()
	e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	if err := command.RegisterView(reg, command.ViewDeps{Emitter: e}); err != nil {
		t.Fatal(err)
	}
	d := pageoptest.Deps()
	d.Settings = api.NewSettings(store)
	reg.SetData(pageData(t, d))
	if err := command.RegisterSettings(reg, d.Settings, func(_ context.Context, p string) error {
		revealed = append(revealed, p)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return reg, e, store, &revealed
}

func TestSettingsCommands(t *testing.T) {
	tests := []struct {
		name     string
		cmd      string
		args     map[string]string
		wantMsg  string // substring of the message
		wantJSON string // substring of the JSON
		wantErr  error
		wantCode connect.Code
	}{
		{name: "get one", cmd: "settings.get", args: map[string]string{"keys": "appearance.font_size"}, wantMsg: "13",
			wantJSON: `{"items":[{"key":"appearance.font_size","value":13}]}`},
		{name: "get all", cmd: "settings.get", wantMsg: `appearance.theme = "system"`,
			wantJSON: `{"key":"keybindings.thread.new","value":"cmd+n"}`},
		{name: "get all: an enum", cmd: "settings.get",
			wantJSON: `{"key":"appearance.theme","value":"system"}`},
		{name: "get unknown", cmd: "settings.get", args: map[string]string{"keys": "nope.nope"}, wantErr: command.ErrInvalidArgs},
		{name: "set", cmd: "settings.set", args: map[string]string{"key": "appearance.font_size", "value": "15"},
			wantMsg: "appearance.font_size = 15", wantJSON: `{"key":"appearance.font_size","value":15}`},
		{name: "set restart field notes it", cmd: "settings.set", args: map[string]string{"key": "appearance.scrollback_lines", "value": "20000"},
			wantMsg: "(applies after a daemon restart)"},
		{name: "set keybinding", cmd: "settings.set", args: map[string]string{"key": "keybindings.thread.new", "value": "Shift+Cmd+N"},
			wantMsg: `keybindings.thread.new = "cmd+shift+n"`},
		{name: "set invalid value", cmd: "settings.set", args: map[string]string{"key": "appearance.font_size", "value": "200"},
			wantCode: connect.CodeInvalidArgument},
		{name: "set reserved chord", cmd: "settings.set", args: map[string]string{"key": "keybindings.thread.new", "value": "cmd+k"},
			wantCode: connect.CodeInvalidArgument},
		{name: "get a list", cmd: "settings.get", args: map[string]string{"keys": "files.include_ignored"}, wantMsg: ".env*, CLAUDE.local.md, .claude/settings.local.json",
			wantJSON: `"value":[".env*","CLAUDE.local.md",".claude/settings.local.json"]`},
		{name: "get all: a list and a switch", cmd: "settings.get", wantMsg: "files.include_ignored = [\".env*\",\"CLAUDE.local.md\",\".claude/settings.local.json\"]\n",
			wantJSON: `{"key":"dictation.enabled","value":false}`},
		{name: "set a list", cmd: "settings.set", args: map[string]string{"key": "appearance.font_family", "value": "SF Mono,Menlo"},
			wantMsg: `appearance.font_family = ["SF Mono","Menlo"]`, wantJSON: `{"key":"appearance.font_family","value":["SF Mono","Menlo"]}`},
		{name: "set a list, as a page's array comes", cmd: "settings.set", args: map[string]string{"key": "threads.snooze_events", "value": "review\nclosed"},
			wantJSON: `"value":["review","closed"]}`},
		{name: "set an empty list", cmd: "settings.set", args: map[string]string{"key": "files.include_ignored", "value": ""},
			wantMsg: "files.include_ignored = []", wantJSON: `{"key":"files.include_ignored","value":[]}`},
		{name: "none is no empty list", cmd: "settings.set", args: map[string]string{"key": "threads.snooze_events", "value": "none"}, wantCode: connect.CodeInvalidArgument},
		{name: "a list is no json", cmd: "settings.set", args: map[string]string{"key": "appearance.font_family", "value": `["Menlo"]`}, wantErr: command.ErrInvalidArgs},
		{name: "an empty text", cmd: "settings.set", args: map[string]string{"key": "projects.branch_prefix", "value": ""}, wantErr: command.ErrInvalidArgs},
		{name: "reset a list", cmd: "settings.reset", args: map[string]string{"key": "plugins.registries"}, wantMsg: "plugins.registries = [] (default)"},
		{name: "set needs a value", cmd: "settings.set", args: map[string]string{"key": "appearance.font_size"}, wantErr: command.ErrInvalidArgs},
		{name: "reset", cmd: "settings.reset", args: map[string]string{"key": "appearance.theme"}, wantMsg: `appearance.theme = "system" (default)`},
		{name: "path", cmd: "settings.path", wantMsg: "settings.toml"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, _, _, _ := newSettingsRegistry(t)
			res, err := reg.Invoke(context.Background(), command.Context{}, tt.cmd, tt.args)
			switch {
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
				return
			case !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if err != nil {
				return
			}
			if !strings.Contains(res.Message, tt.wantMsg) {
				t.Errorf("message = %q, want containing %q", res.Message, tt.wantMsg)
			}
			js, _ := res.EncodeJSON()
			if !strings.Contains(js, tt.wantJSON) {
				t.Errorf("json = %s, want containing %s", js, tt.wantJSON)
			}
		})
	}
}

func TestSettingsRevealAndViews(t *testing.T) {
	reg, e, store, revealed := newSettingsRegistry(t)
	ctx := context.Background()
	if _, err := reg.Invoke(ctx, command.Context{}, "settings.reveal", nil); err != nil {
		t.Fatal(err)
	}
	if len(*revealed) != 1 || (*revealed)[0] != store.Snapshot().Path {
		t.Errorf("revealed = %v", *revealed)
	}
	for _, tt := range []struct{ cmd, view, chord string }{
		{"view.settings", command.ViewSettings, "cmd+,"},
		{"view.help", command.ViewHelp, "cmd+/"},
	} {
		if _, err := reg.Invoke(ctx, command.Context{}, tt.cmd, nil); err != nil {
			t.Fatal(err)
		}
		in := e.Intents()
		if got := in[len(in)-1].GetShowView().GetName(); got != tt.view {
			t.Errorf("%s emitted view %q, want %q", tt.cmd, got, tt.view)
		}
		if c, _ := reg.Get(tt.cmd); len(c.Keybindings) != 1 || c.Keybindings[0] != tt.chord {
			t.Errorf("%s keybindings = %v", tt.cmd, c.Keybindings)
		}
	}
}

// settings.get, set and reset warn (on stderr, via Result.Warnings) when the file does
// not parse or holds values the app ignores, so a hand edit gone wrong is not silent.
func TestSettingsWarnings(t *testing.T) {
	tests := []struct {
		name  string
		file  string
		cmd   string
		args  map[string]string
		want  []string // substrings, one per warning
		value string   // the message, when set
	}{
		{name: "clean file", file: "[appearance]\nfont_size = 15\n", cmd: "settings.get", args: map[string]string{"keys": "appearance.font_size"}, value: "15"},
		{name: "does not parse", file: "[advanced]\n[advanced]\n", cmd: "settings.get", args: map[string]string{"keys": "appearance.font_size"},
			want: []string{"does not parse", "the last settings that loaded are in effect"}, value: "13"},
		{name: "ignored value of the key", file: "[appearance]\nfont_size = 30000\n", cmd: "settings.get", args: map[string]string{"keys": "appearance.font_size"},
			want: []string{"appearance.font_size in ", "is ignored: want 9 to 28, got 30000"}, value: "13"},
		{name: "ignored value of another key", file: "[appearance]\nfont_size = 30000\n", cmd: "settings.get", args: map[string]string{"keys": "appearance.zoom"}, value: "100"},
		{name: "get all lists them", file: "[appearance]\nfont_size = 30000\n[threads]\nnope = 1\n", cmd: "settings.get",
			want: []string{"2 values are ignored", "appearance.font_size, threads.nope"}},
		{name: "set keeps them and says so", file: "[appearance]\nfont_size = 30000\n", cmd: "settings.set", args: map[string]string{"key": "appearance.zoom", "value": "110"},
			want: []string{"1 value is ignored in ", "(kept in the file until fixed", "appearance.font_size"}},
		{name: "reset another key", file: "[appearance]\nfont_size = 30000\n", cmd: "settings.reset", args: map[string]string{"key": "appearance.zoom"},
			want: []string{"1 value is ignored"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, settings.FileName), []byte(tt.file), 0o600); err != nil {
				t.Fatal(err)
			}
			store, err := settingstest.New(context.Background(), dir, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = store.Close() })
			reg := newRegistry()
			d := pageoptest.Deps()
			d.Settings = api.NewSettings(store)
			reg.SetData(pageData(t, d))
			if err := command.RegisterSettings(reg, d.Settings, nil); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), command.Context{}, tt.cmd, tt.args)
			if err != nil {
				t.Fatal(err)
			}
			if tt.value != "" && res.Message != tt.value {
				t.Errorf("message = %q, want %q", res.Message, tt.value)
			}
			got := strings.Join(res.Warnings, "\n")
			if len(res.Warnings) != min(len(tt.want), 1) { // one line, whatever it says
				t.Errorf("warnings = %q", res.Warnings)
			}
			for _, w := range tt.want {
				if !strings.Contains(got, w) {
					t.Errorf("warnings %q lack %q", got, w)
				}
			}
		})
	}
}

// Who may change what. A user-only setting is the user's alone; anyone who says who it is
// changes an ordinary one.
func TestSettingChangeCallers(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "claude")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	const (
		ok = iota
		asks
		refused
	)
	callers := []struct {
		name string
		ctx  command.Context
		yes  bool // the Invoke is confirmed
		// What happens to an ordinary and to a user-only setting.
		ordinary, userOnly int
	}{
		{name: "the app", ctx: command.Context{Window: true, ActiveView: "settings"}, ordinary: ok, userOnly: ok},
		{name: "the app, a thread selected", ctx: command.Context{Window: true, ActiveView: "thread", ActiveThreadID: "s-1"}, ordinary: ok, userOnly: ok},
		{name: "a plain CLI", ctx: command.Context{}, ordinary: ok, userOnly: ok},
		{name: "a thread's CLI", ctx: command.Context{ActiveThreadID: "s-1"}, ordinary: ok, userOnly: refused},
		{name: "a thread's CLI with --yes", ctx: command.Context{ActiveThreadID: "s-1"}, yes: true, ordinary: ok, userOnly: refused},
		{name: "a page", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginPage}, ordinary: ok, userOnly: refused},
		{name: "a page, confirmed", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginPage}, yes: true, ordinary: ok, userOnly: refused},
		{name: "a page with a view", ctx: command.Context{ActiveView: "settings", Origin: command.OriginPage}, yes: true, ordinary: ok, userOnly: refused},
		{name: "an unknown caller", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginUnknown}, ordinary: asks, userOnly: asks},
		{name: "an unknown caller, confirmed", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginUnknown}, yes: true, ordinary: ok, userOnly: refused},
		{name: "a thread's CLI, naming itself", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginCLI}, ordinary: ok, userOnly: refused},
		{name: "a plain CLI, naming itself", ctx: command.Context{Origin: command.OriginCLI}, ordinary: ok, userOnly: ok},
		{name: "a plugin", ctx: command.Context{Origin: command.OriginPlugin}, ordinary: ok, userOnly: refused},
		{name: "a plugin with a view", ctx: command.Context{ActiveView: "settings", Origin: command.OriginPlugin}, ordinary: ok, userOnly: refused},
	}
	settings := []struct {
		name     string
		cmd      string
		key      string
		value    string // set's; reset's is the default
		userOnly bool
		place    string // where a user-only setting's refusal sends the reader
	}{
		{name: "set", cmd: "settings.set", key: "appearance.font_size", value: "15"},
		{name: "reset", cmd: "settings.reset", key: "appearance.font_size"},
		{name: "set the claude path", cmd: "settings.set", key: "advanced.claude_path", value: exe, userOnly: true, place: "Settings → Advanced → claude executable"},
		{name: "reset the claude path", cmd: "settings.reset", key: "advanced.claude_path", userOnly: true, place: "Settings → Advanced → claude executable"},
		{name: "set the gh path", cmd: "settings.set", key: "advanced.gh_path", value: exe, userOnly: true, place: "Settings → Advanced → gh executable"},
		{name: "set the editor", cmd: "settings.set", key: "gitops.editor_command", value: "other {path}", userOnly: true, place: "Settings → Source control → Editor command"},
		{name: "reset the editor", cmd: "settings.reset", key: "gitops.editor_command", userOnly: true, place: "Settings → Source control → Editor command"},
		{name: "set the registries", cmd: "settings.set", key: "plugins.registries", value: "https://github.com/o/r", userOnly: true, place: "Settings → Plugins → Plugin registries"},
		{name: "set the channel", cmd: "settings.set", key: "update.channel", value: "tip", userOnly: true, place: "Settings → General → Channel"},
	}
	for _, c := range callers {
		for _, s := range settings {
			t.Run(c.name+"/"+s.name, func(t *testing.T) {
				reg, _, store, _ := newSettingsRegistry(t)
				// A value to reset from, and the file as it stood.
				seed := map[string]string{"appearance.font_size": "20", "advanced.claude_path": exe, "gitops.editor_command": "code"}
				if _, err := store.Update(context.Background(), seed); err != nil {
					t.Fatal(err)
				}
				before := store.Snapshot().Values[s.key]
				args := map[string]string{"key": s.key}
				if s.cmd == "settings.set" {
					args["value"] = s.value
				}
				_, err := reg.Invoke(context.Background(), c.ctx, s.cmd, args, command.Confirmed(c.yes))
				after := store.Snapshot().Values[s.key]

				want := c.ordinary
				if s.userOnly {
					want = c.userOnly
				}
				var ce *command.ConfirmError
				switch want {
				case ok:
					if err != nil {
						t.Fatalf("refused: %v", err)
					}
					want := s.value
					if s.key == "plugins.registries" {
						want = `["` + s.value + `"]`
					}
					if s.cmd == "settings.set" && after != want {
						t.Errorf("value = %q, want %q", after, want)
					}
				case asks:
					if !errors.As(err, &ce) || ce.Command != s.cmd {
						t.Fatalf("err = %#v, want a question", err)
					}
					if after != before {
						t.Errorf("changed before the answer: %q -> %q", before, after)
					}
				case refused:
					// One text for a model in a thread and a person at a page or a thread's
					// terminal: no pronoun, the page and row to go to, and why this caller cannot.
					want := s.key + " can only be changed by hand, in " + s.place + "; a command from a thread (its terminal too), a page or a plugin cannot change it"
					if errors.As(err, &ce) {
						t.Fatalf("asked %q: a user-only setting is refused, not asked", ce.Message)
					}
					if !command.IsFailed(err) || err.Error() != want {
						t.Fatalf("err = %v, want %q", err, want)
					}
					if after != before {
						t.Errorf("changed: %q -> %q", before, after)
					}
				}
			})
		}
	}
}

// A thread reads a user-only setting without --yes (settings.schema says which are the
// user's), and changing one never asks: it is refused.
func TestSettingUserOnlyListed(t *testing.T) {
	reg, _, _, _ := newSettingsRegistry(t)
	if _, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s-1"}, "settings.get", map[string]string{"keys": "advanced.claude_path"}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"settings.set", "settings.reset"} {
		if c, ok := reg.Get(name); !ok || c.Confirm != "" {
			t.Errorf("%s has a Confirm: its --yes would reach every agent's help", name)
		}
	}
}
