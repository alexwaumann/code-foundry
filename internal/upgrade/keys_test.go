package upgrade

import (
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	commandall "github.com/alexwaumann/code-foundry/internal/command/all"
)

func TestKeysWindow(t *testing.T) {
	step := step100(t, "keys-window")
	const others = "# mine\n[threads]\ntab.auto-name = \"no key\"\n\n"
	tests := []struct {
		name, file, want string // want: "" when the file stays as it is
	}{
		{
			name: "the names change and nothing else",
			file: others + "[keybindings] # keys\n\"pane.focus.left\"   = \"cmd+alt+u\" # vim\n'tab.auto-name' = \"none\"\n\"thread.new\" = \"cmd+n\"\n",
			want: others + "[keybindings] # keys\n\"pane.focus left\"   = \"cmd+alt+u\" # vim\n\"tab.rename --auto\" = \"none\"\n\"thread.new\" = \"cmd+n\"\n",
		},
		{
			name: "a command that is now a row with an id",
			file: "[keybindings]\n\"thread.close\" = \"cmd+shift+w\"\n\"pane.split\" = \"cmd+\\\\\"\n",
			want: "[keybindings]\n\"tab.close --thread active\" = \"cmd+shift+w\"\n\"tab.move --edge right\" = \"cmd+\\\\\"\n",
		},
		{name: "a bare key with dots, and no line end", file: "[keybindings]\npane.focus.left = \"cmd+alt+u\"", want: "[keybindings]\n\"pane.focus left\" = \"cmd+alt+u\""},
		{name: "a call that is bound already keeps its key", file: "[keybindings]\n\"pane.focus.left\" = \"cmd+alt+u\"\n\"pane.focus left\" = \"cmd+alt+j\"\n"},
		{name: "a name of another area", file: "[keybindings]\n\"view.inline\" = \"cmd+alt+u\"\n"},
		{name: "spread over a table", file: "[keybindings.pane]\nfocus.left = \"cmd+alt+u\"\n"},
		{name: "in a comment, and in a string", file: "[keybindings]\n# \"pane.focus.left\" = \"cmd+alt+u\"\n\"x\" = \"\"\"\ntab.next = 1\n\"\"\"\n"},
		{name: "nothing to change", file: "[appearance]\nfont_size = 15\n"},
		{name: "no settings file"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := oldHome(t)
			if tt.file != "" {
				h.write("settings.toml", tt.file)
				h.write("settings.toml.lastgood", tt.file)
			}
			want, copies := tt.want, 2
			if want == "" {
				want, copies = tt.file, 0
			}
			// The second start is that of a daemon killed before it recorded the step.
			for range 2 {
				if err := h.start(step); err != nil {
					t.Fatal(err)
				}
				for _, name := range []string{"settings.toml", "settings.toml.lastgood"} {
					if got := h.read(name); got != want {
						t.Errorf("%s is %q, want %q", name, got, want)
					}
				}
				if h.read("upgrades/done") != "1.0.0/keys-window\n" {
					t.Errorf("record %q, log:\n%s", h.read("upgrades/done"), h.log.String())
				}
				h.write("upgrades/done", "")
			}
			if got := h.copies(); len(got) != copies {
				t.Errorf("copies %v, want %d", got, copies)
			}
		})
	}

	// The user has to correct the file, and the app runs meanwhile on the copy, which keeps its
	// names until the file can have the new ones too.
	t.Run("a file that does not parse", func(t *testing.T) {
		h := oldHome(t)
		const good = "[keybindings]\n\"tab.next\" = \"f5\"\n"
		h.write("settings.toml", "[keybindings\n\"tab.next\" = \"f5\"\n")
		h.write("settings.toml.lastgood", good)
		if err := h.start(step); err != nil {
			t.Fatal(err)
		}
		if h.read("settings.toml.lastgood") != good || h.read("upgrades/done") != "" || !strings.Contains(h.log.String(), "level=ERROR") {
			t.Errorf("copy %q, record %q, log:\n%s", h.read("settings.toml.lastgood"), h.read("upgrades/done"), h.log.String())
		}
		h.write("settings.toml", good)
		if err := h.start(step); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"settings.toml", "settings.toml.lastgood"} {
			if got := h.read(name); got != "[keybindings]\n\"tab.focus next\" = \"f5\"\n" {
				t.Errorf("%s is %q", name, got)
			}
		}
	})
}

// The pull request commands' keys: a renamed one, and pr.open, whose key opened the branch's on
// GitHub and now gives it the flag that does.
func TestKeysGitHub(t *testing.T) {
	h := oldHome(t)
	const file = "[keybindings]\n\"view.pullrequests\" = \"cmd+alt+p\"\n\"pr.open\" = \"cmd+alt+o\"\n\"view.help\" = \"f1\"\n"
	h.write("settings.toml", file)
	h.write("settings.toml.lastgood", file)
	if err := h.start(step100(t, "keys-github")); err != nil {
		t.Fatal(err)
	}
	const want = "[keybindings]\n\"pr.dashboard.open\" = \"cmd+alt+p\"\n\"pr.open --browser\" = \"cmd+alt+o\"\n\"view.help\" = \"f1\"\n"
	if got := h.read("settings.toml"); got != want {
		t.Errorf("settings.toml is %q, want %q", got, want)
	}
	if h.read("upgrades/done") != "1.0.0/keys-github\n" {
		t.Errorf("record %q, log:\n%s", h.read("upgrades/done"), h.log.String())
	}
}

// A key the user gave Save File keeps working: file.save is file.write now, and the window's cmd+S
// with it.
func TestKeysFileSave(t *testing.T) {
	h := oldHome(t)
	const file = "[keybindings]\n\"file.save\" = \"cmd+alt+s\" # mine\n\"file.find\" = \"cmd+p\"\n"
	h.write("settings.toml", file)
	if err := h.start(step100(t, "keys-file-save")); err != nil {
		t.Fatal(err)
	}
	const want = "[keybindings]\n\"file.write\" = \"cmd+alt+s\" # mine\n\"file.find\" = \"cmd+p\"\n"
	if got := h.read("settings.toml"); got != want {
		t.Errorf("settings.toml is %q, want %q", got, want)
	}
	if h.read("upgrades/done") != "1.0.0/keys-file-save\n" {
		t.Errorf("record %q, log:\n%s", h.read("upgrades/done"), h.log.String())
	}
}

// The app's commands' keys: renamed ones, two old names of one call, and theme.reset, which stays.
func TestKeysApp(t *testing.T) {
	step := step100(t, "keys-app")
	for _, tt := range []struct {
		name, file, want string // want: "" when the file stays as it is
	}{
		{
			name: "the names change and nothing else",
			file: "[keybindings]\n\"app.relaunch\" = \"cmd+alt+r\" # mine\n\"view.settings\" = \"cmd+,\"\n\"theme.set-scheme\" = \"f6\"\n",
			want: "[keybindings]\n\"app.restart --window\" = \"cmd+alt+r\" # mine\n\"settings.open\" = \"cmd+,\"\n\"settings.set appearance.theme\" = \"f6\"\n",
		},
		{
			name: "two old names of one call: the first gets it",
			file: "[keybindings]\n\"theme.pick\" = \"f7\"\n\"theme.edit\" = \"f8\"\n",
			want: "[keybindings]\n\"theme.open\" = \"f7\"\n\"theme.edit\" = \"f8\"\n",
		},
		{name: "a slot of its own", file: "[keybindings]\n\"theme.reset\" = \"f9\"\n"},
		{name: "a name of another area", file: "[keybindings]\n\"pane.focus.left\" = \"cmd+alt+u\"\n"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			h := oldHome(t)
			h.write("settings.toml", tt.file)
			want := tt.want
			if want == "" {
				want = tt.file
			}
			if err := h.start(step); err != nil {
				t.Fatal(err)
			}
			if got := h.read("settings.toml"); got != want {
				t.Errorf("settings.toml is %q, want %q", got, want)
			}
			if h.read("upgrades/done") != "1.0.0/keys-app\n" {
				t.Errorf("record %q, log:\n%s", h.read("upgrades/done"), h.log.String())
			}
		})
	}
}

// Each old name of a table of renameKeys is one of internal/command's, and its call is one that a
// key can run today. The step itself does not look: it is to work as it was written.
func TestKeyTablesAreCommandsNames(t *testing.T) {
	reg := command.NewRegistry()
	if err := commandall.Register(reg, commandall.Deps{Emitter: noWindows{}}); err != nil {
		t.Fatal(err)
	}
	calls := map[string]bool{}
	for _, l := range reg.Declared() {
		for _, c := range l.Calls {
			calls[c.Call] = !c.NoKeybinding
		}
	}
	// pr.open kept its name, and a key gives it a flag that it did not need before (keysGitHub).
	// file.search was the find bar's and is now the name of the read that searches files for
	// text, which no key runs: a key bound to it still meant the find bar (keysFiles).
	kept := map[string]bool{"pr.open": true, "file.search": true}
	for step, table := range map[string]map[string]string{"keys-window": keysWindow, "keys-github": keysGitHub, "keys-app": keysApp, "keys-plugins": keysPlugins, "keys-projects": keysProjects, "keys-files": keysFiles, "keys-work": keysWork, "keys-file-save": keysFileSave} {
		for from, to := range table {
			// A command that became the window's own (view.thread-info -> thread.info) is gone for
			// a thread or the CLI, and is still renamed for a key.
			if command.WhyGone(from) == "" && !kept[from] {
				t.Errorf("%s: %s is no name that internal/command renamed", step, from)
			}
			if !calls[to] {
				t.Errorf("%s: %s: no key can run %q", step, from, to)
			}
		}
	}
}

type noWindows struct{}

func (noWindows) Emit(*v1.UiIntent) int { return 0 }
func (noWindows) Windows() int          { return 0 }
