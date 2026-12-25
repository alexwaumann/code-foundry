package daemon

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
)

// A settings file written for the classic window keeps working with the shell's keymap: an
// override that names a command that is gone (the side and bottom panel verbs), or whose chord
// is now another command's default, is reported as an issue and dropped, the command it
// collides with keeps its chord, and the rest of the file applies. Nothing is fatal.
func TestStaleKeybindingOverrides(t *testing.T) {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: &commandtest.Emitter{}}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), settings.FileName)
	file := `[keybindings]
"view.bottom.toggle" = "cmd+j"
"thread.next --back" = "cmd+shift+["
"pr.dashboard.open" = "cmd+shift+w"
"view.panel.gone" = "cmd+y"
"view.panel.toggle" = "cmd+shift+e"
"view.panel.expand" = "cmd+shift+x"
"view.panel.new-tab" = "cmd+shift+n"
"view.panel.split" = "cmd+\\"
"help.open" = "cmd+alt+\\"
"thread.rename" = "f2+cmd"
"project.open" = "cmd+ctrl+1"
"usage.open" = "cmd+shift+k"
`
	if err := os.WriteFile(path, []byte(file), 0o600); err != nil {
		t.Fatal(err)
	}
	st, err := settings.Open(context.Background(), settings.Options{Path: path, Log: slog.New(slog.DiscardHandler)})
	if err != nil {
		t.Fatalf("a stale keybindings table must not stop the settings: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	applySettings(st, reg, new(slog.LevelVar), false)

	issues := map[string]string{}
	for _, is := range st.Snapshot().Issues {
		issues[strings.TrimPrefix(is.Key, "keybindings.")] = is.Message
	}
	wantIssue := map[string]string{
		"view.bottom.toggle": `unknown command "view.bottom.toggle"`,
		"view.panel.toggle":  `unknown command "view.panel.toggle"`,
		"view.panel.expand":  `unknown command "view.panel.expand"`,
		"view.panel.new-tab": `unknown command "view.panel.new-tab"`,
		"view.panel.split":   `unknown command "view.panel.split"`,
		"thread.next --back": "cmd+shift+[ is already bound to tab.focus previous",
		"pr.dashboard.open":  "cmd+shift+w is already bound to pane.close",
		"view.panel.gone":    `unknown command "view.panel.gone"`,
		"thread.rename":      "unknown key",
		"project.open":       "cmd+ctrl+1 is reserved by the app",
	}
	for name, want := range wantIssue {
		if got, ok := issues[name]; !ok || !strings.Contains(got, want) {
			t.Errorf("%s: issue %q, want one containing %q (issues: %v)", name, got, want, issues)
		}
	}
	for _, name := range []string{"help.open", "usage.open"} {
		if msg, ok := issues[name]; ok {
			t.Errorf("%s: unexpected issue %q", name, msg)
		}
	}

	bound := map[string][]string{}
	for _, c := range reg.Declared() {
		for _, call := range c.Calls {
			bound[call.Call] = call.Keybindings
		}
	}
	chords := func(call string) []string {
		keys, ok := bound[call]
		if !ok {
			t.Fatalf("%s not registered", call)
		}
		return keys
	}
	for name, want := range map[string][]string{
		// The new defaults win over a stale override.
		"terminal.quick":     {"cmd+j"},
		"tab.focus previous": {"cmd+shift+["},
		"pane.close":         {"cmd+shift+w"},
		// Rejected overrides leave the command on its own default (none, since the shell).
		"thread.next --back": nil,
		"pr.dashboard.open":  nil,
		"project.open":       nil,
		// A free retired chord may be bound again; an unrelated override applies.
		"help.open":  {"cmd+alt+\\"},
		"usage.open": {"cmd+shift+k"},
	} {
		if got := chords(name); !slices.Equal(got, want) && (len(got) != 0 || len(want) != 0) {
			t.Errorf("%s keybindings = %v, want %v", name, got, want)
		}
	}
}

// The archive, snooze and Needs you chords became defaults later, and were the user's to bind
// before (cmd+shift+n and cmd+shift+s free, cmd+shift+a reserved and refused): an override
// that already names one keeps it, and the new default's command goes without that chord (its
// value reads "none"), with no issue: nothing in the file is ignored. Nothing ends up on two
// commands. Next Finished Thread's cmd+shift+b came later by the same rule.
func TestPutAwayChordsKeepUserOverrides(t *testing.T) {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: &commandtest.Emitter{}}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), settings.FileName)
	file := `[keybindings]
"thread.new" = "cmd+shift+n"
"usage.open" = "cmd+shift+a"
"thread.pin" = "cmd+shift+s"
"thread.fork" = "cmd+shift+b"
`
	if err := os.WriteFile(path, []byte(file), 0o600); err != nil {
		t.Fatal(err)
	}
	st, err := settings.Open(context.Background(), settings.Options{Path: path, Log: slog.New(slog.DiscardHandler)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	applySettings(st, reg, new(slog.LevelVar), false)

	if is := st.Snapshot().Issues; len(is) != 0 {
		t.Errorf("issues = %v, want none", is)
	}
	for _, name := range []string{"thread.next waiting", "thread.archive", "thread.snooze --snoozed", "thread.next done"} {
		if v := st.Snapshot().Values[settings.KeybindingKey(name)]; v != settings.KeybindingNone {
			t.Errorf("%s value = %q, want none", name, v)
		}
	}
	owners := map[string][]string{}
	for _, c := range reg.Declared() {
		for _, call := range c.Calls {
			for _, k := range call.Keybindings {
				owners[k] = append(owners[k], call.Call)
			}
		}
	}
	for chord, want := range map[string]string{"cmd+shift+n": "thread.new", "cmd+shift+a": "usage.open", "cmd+shift+s": "thread.pin", "cmd+shift+b": "thread.fork"} {
		if got := owners[chord]; !slices.Equal(got, []string{want}) {
			t.Errorf("%s runs %v, want only %s", chord, got, want)
		}
	}
	// The file keeps the user's lines as they were, and gains nothing for the yielded ones.
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(b) != file {
		t.Errorf("settings file =\n%s\nwant it untouched", b)
	}
	// Binding the yielded command to a chord of its own takes it back.
	if _, err := st.Update(context.Background(), map[string]string{settings.KeybindingKey("thread.next waiting"): "cmd+alt+n"}); err != nil {
		t.Fatal(err)
	}
	owners = map[string][]string{}
	for _, c := range reg.Declared() {
		for _, call := range c.Calls {
			for _, k := range call.Keybindings {
				owners[k] = append(owners[k], call.Call)
			}
		}
	}
	if got := owners["cmd+alt+n"]; !slices.Equal(got, []string{"thread.next waiting"}) {
		t.Errorf("cmd+alt+n runs %v after the row's own override", got)
	}
	if v := st.Snapshot().Values[settings.KeybindingKey("thread.next waiting")]; v != "cmd+alt+n" {
		t.Errorf("thread.next waiting value = %q after its own override", v)
	}
}
