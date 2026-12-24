package settings

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestRenameKeybindings(t *testing.T) {
	names := map[string]string{
		"pane.focus.left": "pane.focus left",
		"tab.auto-name":   "tab.rename --auto",
		"theme.set-dark":  "theme.set <theme>",
	}
	renamed := func(call string) (string, bool) { to, ok := names[call]; return to, ok }
	tests := []struct {
		name, in, want string
		moved          []RenamedKeybinding
	}{
		{
			name: "the names change and nothing else",
			in: "# mine\n[threads]\ntab.auto-name = \"no key\"\n\n[keybindings] # keys\n" +
				"\"pane.focus.left\"   = \"cmd+alt+u\" # vim\n'tab.auto-name' = \"none\"\n\"thread.new\" = \"cmd+n\"\n",
			want: "# mine\n[threads]\ntab.auto-name = \"no key\"\n\n[keybindings] # keys\n" +
				"\"pane.focus left\"   = \"cmd+alt+u\" # vim\n\"tab.rename --auto\" = \"none\"\n\"thread.new\" = \"cmd+n\"\n",
			moved: []RenamedKeybinding{{"pane.focus.left", "pane.focus left"}, {"tab.auto-name", "tab.rename --auto"}},
		},
		{
			name:  "a bare key with dots, and no line end",
			in:    "[keybindings]\npane.focus.left = \"cmd+alt+u\"",
			want:  "[keybindings]\n\"pane.focus left\" = \"cmd+alt+u\"",
			moved: []RenamedKeybinding{{"pane.focus.left", "pane.focus left"}},
		},
		{
			name: "a call that is bound already keeps its key",
			in:   "[keybindings]\n\"pane.focus.left\" = \"cmd+alt+u\"\n\"pane.focus left\" = \"cmd+alt+j\"\n",
		},
		{name: "a call that is not whole", in: "[keybindings]\n\"theme.set-dark\" = \"cmd+alt+u\"\n"},
		{name: "spread over a table", in: "[keybindings.pane]\nfocus.left = \"cmd+alt+u\"\n"},
		{name: "a comment", in: "[keybindings]\n# \"pane.focus.left\" = \"cmd+alt+u\"\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "settings.toml")
			for _, p := range []string{path, path + LastGoodSuffix} {
				if err := os.WriteFile(p, []byte(tt.in), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			moved, err := RenameKeybindings(path, renamed)
			if err != nil || !slices.Equal(moved, tt.moved) {
				t.Errorf("moved %v, %v; want %v", moved, err, tt.moved)
			}
			want := tt.want
			if want == "" {
				want = tt.in
			}
			for _, p := range []string{path, path + LastGoodSuffix} {
				if got, _ := os.ReadFile(p); string(got) != want {
					t.Errorf("%s =\n%s\nwant\n%s", filepath.Base(p), got, want)
				}
			}
			if again, err := RenameKeybindings(path, renamed); err != nil || len(again) != 0 {
				t.Errorf("a second time: %v, %v", again, err)
			}
		})
	}
	t.Run("no file", func(t *testing.T) {
		if moved, err := RenameKeybindings(filepath.Join(t.TempDir(), "settings.toml"), renamed); err != nil || moved != nil {
			t.Errorf("= %v, %v", moved, err)
		}
	})
	t.Run("a file that does not parse stays, and the copy that did is changed", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "settings.toml")
		if err := errors.Join(
			os.WriteFile(path, []byte("[keybindings\n\"pane.focus.left\" = \"f5\"\n"), 0o600),
			os.WriteFile(path+LastGoodSuffix, []byte("[keybindings]\n\"pane.focus.left\" = \"f5\"\n"), 0o600),
		); err != nil {
			t.Fatal(err)
		}
		if _, err := RenameKeybindings(path, renamed); !errors.Is(err, ErrFileInvalid) {
			t.Errorf("err = %v, want ErrFileInvalid", err)
		}
		if got, _ := os.ReadFile(path + LastGoodSuffix); string(got) != "[keybindings]\n\"pane.focus left\" = \"f5\"\n" {
			t.Errorf("copy =\n%s", got)
		}
	})
}
