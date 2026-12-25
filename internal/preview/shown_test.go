package preview

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/paths"
)

// TestShowable is what the user may show to a plugin's view of one File tab: a file that pages
// may not read for its keys, and of Code Foundry's own data only what the app opens for them.
func TestShowable(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := func(rel string) string { return filepath.Join(home, rel) }
	cf, other := paths.New(h(".code-foundry")), paths.New(h("cf-2"))
	for _, p := range []string{
		h(".npmrc"), h(".ssh/config"), h(".config/gh/hosts.yml"), h("notes.txt"),
		cf.Token(), cf.Port(), cf.PagesPort(), cf.PagesKey(), cf.DB(), h(".code-foundry/settings.toml"),
		filepath.Join(cf.Workspaces(), "ws-1/CLAUDE.md"), filepath.Join(cf.Workspaces(), "ws-1/AGENTS.md"),
		filepath.Join(cf.Workspaces(), "ws-1/notes.md"), filepath.Join(cf.DisabledSkills(), "lint/SKILL.md"),
		filepath.Join(cf.Plugins(), "notes/plugin.json"), filepath.Join(cf.Memory(), "MEMORY.md"),
		other.Token(), filepath.Join(other.Home(), "settings.toml"),
	} {
		write(t, p, "x")
	}
	for link, target := range map[string]string{
		h("token-link"):    cf.Token(),
		h("settings-link"): h(".code-foundry/settings.toml"),
		h("npmrc-link"):    h(".npmrc"),
		h("ws-link"):       filepath.Join(cf.Workspaces(), "ws-1"),
		// A name of the list that is a link: what it leads to is not what the app opens.
		filepath.Join(cf.DisabledSkills(), "evil/SKILL.md"): cf.Token(),
	} {
		if err := os.MkdirAll(filepath.Dir(link), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
	}
	// Hard links: to the token from a folder of keys, and a second name for .pypirc.
	write(t, h(".pypirc"), "x")
	for link, target := range map[string]string{h(".ssh/token"): cf.Token(), h(".netrc"): h(".pypirc")} {
		if err := os.Link(target, link); err != nil {
			t.Fatal(err)
		}
	}
	f := NewFloor(home, cf)
	for _, tc := range []struct {
		name string
		p    string
		want bool
	}{
		{"a file of tokens", h(".npmrc"), true},
		{"in a folder of keys", h(".ssh/config"), true},
		{"a tool's token file", h(".config/gh/hosts.yml"), true},
		{"through a link to it", h("npmrc-link"), true},
		{"the settings", h(".code-foundry/settings.toml"), true},
		{"through a link to the settings", h("settings-link"), true},
		{"a workspace's instructions", filepath.Join(cf.Workspaces(), "ws-1/CLAUDE.md"), true},
		{"or AGENTS.md", filepath.Join(cf.Workspaces(), "ws-1/AGENTS.md"), true},
		{"through a link to the workspace's folder", h("ws-link/CLAUDE.md"), true},
		{"a turned-off skill", filepath.Join(cf.DisabledSkills(), "lint/SKILL.md"), true},
		{"another file of a workspace", filepath.Join(cf.Workspaces(), "ws-1/notes.md"), false},
		{"a plugin's manifest", filepath.Join(cf.Plugins(), "notes/plugin.json"), false},
		{"the app memory", filepath.Join(cf.Memory(), "MEMORY.md"), false},
		{"the token", cf.Token(), false},
		{"the port", cf.Port(), false},
		{"the pages port", cf.PagesPort(), false},
		{"the pages key", cf.PagesKey(), false},
		{"the database", cf.DB(), false},
		{"through a link to the token", h("token-link"), false},
		{"a name of the list that leads to the token", filepath.Join(cf.DisabledSkills(), "evil/SKILL.md"), false},
		{"a hard link to the token", h(".ssh/token"), false},
		{"a file of keys with a second name", h(".netrc"), false},
		{"another home's token", other.Token(), false},
		{"another home's settings", filepath.Join(other.Home(), "settings.toml"), false},
		{"a folder of keys", h(".ssh"), false},
		{"nothing there", h(".aws/credentials"), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := f.Showable(tc.p); got != tc.want {
				t.Errorf("Showable(%s) = %v, want %v", tc.p, got, tc.want)
			}
		})
	}
}
