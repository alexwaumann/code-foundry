package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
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

// The settings are checked all before any is written: one refused leaves the others as they were.
func TestSettingsSetOneRefusedChangesNothing(t *testing.T) {
	reg, _, _, _ := newSettingsRegistry(t)
	ctx := context.Background()
	_, err := reg.Invoke(ctx, command.Context{}, "settings.set", map[string]string{"key": "appearance.font_size\nappearance.theme", "value": "15\npurple"})
	if connect.CodeOf(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), "purple") {
		t.Fatalf("err = %v, want the refused value named", err)
	}
	res, err := reg.Invoke(ctx, command.Context{}, "settings.get", map[string]string{"keys": "appearance.font_size"})
	if err != nil {
		t.Fatal(err)
	}
	if js := slimSettings(t, res); !strings.Contains(js, `"value":13`) {
		t.Errorf("font size was written: %s", js)
	}
}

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
	set := api.NewSettings(store)
	d.Settings = set
	reg.SetData(pageData(t, d))
	if err := command.RegisterSettings(reg, command.SettingsDeps{Settings: set}); err != nil {
		t.Fatal(err)
	}
	if err := command.RegisterFileOpenIn(reg, command.FileOpenInDeps{Settings: set, Reveal: func(_ context.Context, p string) error {
		revealed = append(revealed, p)
		return nil
	}}); err != nil {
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
			wantJSON: `"items":[{"key":"appearance.font_size","value":13}]}`},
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
		{name: "path", cmd: "settings.get", args: map[string]string{"keys": "appearance.font_size"}, wantJSON: `settings.toml"`},
		{name: "set two", cmd: "settings.set", args: map[string]string{"key": "appearance.font_size\nappearance.theme", "value": "15\ndark"},
			wantMsg: "appearance.font_size = 15\nappearance.theme = \"dark\"", wantJSON: `"items":[{"key":"appearance.theme","value":"dark"},{"key":"appearance.font_size","value":15}]}`},
		{name: "a value for each key", cmd: "settings.set", args: map[string]string{"key": "appearance.font_size\nappearance.theme", "value": "15"},
			wantErr: command.ErrInvalidArgs},
		{name: "a key twice", cmd: "settings.set", args: map[string]string{"key": "appearance.font_size\nappearance.font_size", "value": "15\n16"},
			wantErr: command.ErrInvalidArgs},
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
			js := slimSettings(t, res)
			if !strings.Contains(js, tt.wantJSON) {
				t.Errorf("json = %s, want containing %s", js, tt.wantJSON)
			}
		})
	}
}

// slimSettings is res's JSON with each setting's key and value alone, after the file's path.
func slimSettings(t *testing.T, res command.Result) string {
	t.Helper()
	js, err := res.EncodeJSON()
	if err != nil {
		t.Fatal(err)
	}
	var full struct {
		Path  string `json:"path,omitempty"`
		Items []struct {
			Key   string          `json:"key"`
			Value json.RawMessage `json:"value,omitempty"`
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(js), &full); err != nil {
		return js
	}
	out, _ := json.Marshal(full)
	return string(out)
}

func TestSettingsRevealAndViews(t *testing.T) {
	reg, e, store, revealed := newSettingsRegistry(t)
	ctx := context.Background()
	if _, err := reg.Invoke(ctx, command.Context{}, "file.open-in", map[string]string{"settings": "true", "app": "com.apple.finder"}); err != nil {
		t.Fatal(err)
	}
	if len(*revealed) != 1 || (*revealed)[0] != store.Snapshot().Path {
		t.Errorf("revealed = %v", *revealed)
	}
	for _, tt := range []struct{ cmd, view, chord string }{
		{"settings.open", command.ViewSettings, "cmd+,"},
		{"help.open", command.ViewHelp, "cmd+/"},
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
			set := api.NewSettings(store)
			d.Settings = set
			reg.SetData(pageData(t, d))
			if err := command.RegisterSettings(reg, command.SettingsDeps{Settings: set}); err != nil {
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
// changes an ordinary one. One that names a program or where plugins come from asks a page
// first (a thread's call is TestSettingsThatAsk's).
func TestSettingChangeCallers(t *testing.T) {
	dir := t.TempDir()
	exe, other := filepath.Join(dir, "claude"), filepath.Join(dir, "claude-2")
	for _, p := range []string{exe, other} {
		if err := os.WriteFile(p, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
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
		// What happens to an ordinary setting, to one that asks and to a user-only one.
		ordinary, asking, userOnly int
	}{
		{name: "the app", ctx: command.Context{Window: true, ActiveView: "settings"}, ordinary: ok, asking: ok, userOnly: ok},
		{name: "the app, a thread selected", ctx: command.Context{Window: true, ActiveView: "thread", ActiveThreadID: "s-1"}, ordinary: ok, asking: ok, userOnly: ok},
		{name: "a plain CLI", ctx: command.Context{}, ordinary: ok, asking: ok, userOnly: ok},
		{name: "a thread's CLI", ctx: command.Context{ActiveThreadID: "s-1"}, ordinary: ok, asking: ok, userOnly: refused},
		{name: "a thread's CLI with --yes", ctx: command.Context{ActiveThreadID: "s-1"}, yes: true, ordinary: ok, asking: ok, userOnly: refused},
		{name: "a page", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginPage}, ordinary: ok, asking: asks, userOnly: refused},
		{name: "a page, confirmed", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginPage}, yes: true, ordinary: ok, asking: ok, userOnly: refused},
		{name: "a page with a view", ctx: command.Context{ActiveView: "settings", Origin: command.OriginPage}, yes: true, ordinary: ok, asking: ok, userOnly: refused},
		{name: "an unknown caller", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginUnknown}, ordinary: asks, asking: asks, userOnly: asks},
		{name: "an unknown caller, confirmed", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginUnknown}, yes: true, ordinary: ok, asking: ok, userOnly: refused},
		{name: "a thread's CLI, naming itself", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginCLI}, ordinary: ok, asking: ok, userOnly: refused},
		{name: "a plain CLI, naming itself", ctx: command.Context{Origin: command.OriginCLI}, ordinary: ok, asking: ok, userOnly: ok},
		{name: "a plugin", ctx: command.Context{Origin: command.OriginPlugin}, ordinary: ok, asking: ok, userOnly: refused},
		{name: "a plugin with a view", ctx: command.Context{ActiveView: "settings", Origin: command.OriginPlugin}, ordinary: ok, asking: ok, userOnly: refused},
	}
	settings := []struct {
		name     string
		cmd      string
		key      string
		value    string // set's; reset's is the default
		asking   bool
		userOnly bool
		place    string // where a user-only setting's refusal sends the reader
	}{
		{name: "set", cmd: "settings.set", key: "appearance.font_size", value: "15"},
		{name: "reset", cmd: "settings.reset", key: "appearance.font_size"},
		{name: "set the claude path", cmd: "settings.set", key: "advanced.claude_path", value: other, asking: true},
		{name: "reset the claude path", cmd: "settings.reset", key: "advanced.claude_path", asking: true},
		{name: "set the gh path", cmd: "settings.set", key: "advanced.gh_path", value: exe, asking: true},
		{name: "set the editor", cmd: "settings.set", key: "gitops.editor_command", value: "other {path}", asking: true},
		{name: "reset the editor", cmd: "settings.reset", key: "gitops.editor_command", asking: true},
		{name: "set the registries", cmd: "settings.set", key: "plugins.registries", value: "https://github.com/o/r", asking: true},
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
				switch {
				case s.userOnly:
					want = c.userOnly
				case s.asking:
					want = c.asking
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

// What a thread's change of a setting that names a program asks: one card for the whole call,
// which a yes carries out whole. A thread out of a sandbox could write the file itself, and a
// change to what the setting is already changes nothing: neither asks.
func TestSettingsThatAsk(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "claude")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name, cmd, by string
		args          map[string]string
		title, shows  string
		note          string   // in the note
		call          []string // key, value of the call it holds; nil when nothing is asked
	}{
		{name: "the claude executable", cmd: "settings.set", by: "s-1", args: map[string]string{"key": "advanced.claude_path", "value": exe},
			title: "Change the claude executable?", shows: exe, note: "Every thread runs it as Claude, outside any sandbox. It applies after a daemon restart.",
			call: []string{"advanced.claude_path", exe}},
		{name: "several, of which one asks", cmd: "settings.set", by: "s-1", args: map[string]string{"key": "appearance.font_size\nplugins.registries", "value": "15\nhttps://github.com/o/r"},
			title: "Change these settings?", shows: "appearance.font_size = 15\nplugins.registries = https://github.com/o/r", note: "Plugin registries: Browse all lists",
			call: []string{"appearance.font_size\nplugins.registries", "15\nhttps://github.com/o/r"}},
		{name: "the editor back to its default", cmd: "settings.reset", by: "s-1", args: map[string]string{"key": "gitops.editor_command"},
			title: "Reset the editor command?", note: "It goes back to its default, auto-detect. Open in Editor runs it", call: []string{"gitops.editor_command"}},
		{name: "a thread out of a sandbox", cmd: "settings.set", by: "s-free", args: map[string]string{"key": "advanced.claude_path", "value": exe}},
		{name: "the value it has", cmd: "settings.set", by: "s-1", args: map[string]string{"key": "gitops.editor_command", "value": "code"}},
		{name: "an ordinary setting", cmd: "settings.set", by: "s-1", args: map[string]string{"key": "appearance.font_size", "value": "15"}},
		{name: "a setting that has its default", cmd: "settings.reset", by: "s-1", args: map[string]string{"key": "advanced.gh_path"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, _, store, _ := newSettingsRegistry(t)
			q := &userQueue{}
			reg.SetUserQueue(q)
			if _, err := store.Update(context.Background(), map[string]string{"gitops.editor_command": "code"}); err != nil {
				t.Fatal(err)
			}
			before := maps.Clone(store.Snapshot().Values)
			if _, err := reg.Invoke(context.Background(), byThread(tt.by), tt.cmd, tt.args); err != nil {
				t.Fatal(err)
			}
			a := q.take()
			if tt.call == nil {
				if a != nil {
					t.Errorf("asked %+v", a)
				}
				return
			}
			if a == nil {
				t.Fatal("nothing asked")
			}
			if !maps.Equal(store.Snapshot().Values, before) {
				t.Error("changed before the user's yes")
			}
			// A value is no command line: it is shown as it is.
			if a.Title != tt.title || a.Text != tt.shows || a.Command != "" || !strings.Contains(a.Note, tt.note) || a.InThread || a.Danger {
				t.Errorf("asked %+v", a)
			}
			want := map[string]string{"key": tt.call[0]}
			if len(tt.call) > 1 {
				want["value"] = tt.call[1]
			}
			if a.Call == nil || a.Call.Command != tt.cmd || !maps.Equal(a.Call.Args, want) {
				t.Fatalf("calls %+v, want %v", a.Call, want)
			}
			if _, err := reg.CarryOut(context.Background(), "s-1", *a.Call); err != nil || maps.Equal(store.Snapshot().Values, before) || q.take() != nil {
				t.Errorf("the yes: %v", err)
			}
		})
	}
}

// A thread reads a user-only setting without --yes (settings.get says which are the
// user's), and changing one never asks: it is refused.
func TestSettingUserOnlyListed(t *testing.T) {
	reg, _, _, _ := newSettingsRegistry(t)
	if _, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s-1"}, "settings.get", map[string]string{"keys": "update.channel"}); err != nil {
		t.Fatal(err)
	}
	// settings.set asks only before a switch of layout.threads_open_as closes tabs: its --yes says
	// yes to that, and a user-only setting stays refused with it.
	if c, ok := reg.Get("settings.reset"); !ok || c.Confirm != "" {
		t.Error("settings.reset has a Confirm: its --yes would reach every agent's help")
	}
	_, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s-1"}, "settings.set", map[string]string{"key": "update.channel", "value": "tip"}, command.Yes("cli"))
	if err == nil || !strings.Contains(err.Error(), "can only be changed by hand") {
		t.Errorf("a thread's --yes: %v", err)
	}
}
