package pluginskills

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

func skillMD(desc string) *fstest.MapFile {
	return &fstest.MapFile{Data: []byte("---\ndescription: " + desc + "\n---\nBody.")}
}

func TestRead(t *testing.T) {
	many := fstest.MapFS{}
	for _, f := range []string{"a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"} {
		many["skills/"+f+"/SKILL.md"] = skillMD("Skill " + f + ".")
	}
	tests := []struct {
		name   string
		fs     fstest.MapFS
		plugin string
		want   []Skill
		issues []string
	}{
		{
			name:   "names after the plugin, by name",
			plugin: "hello",
			fs: fstest.MapFS{
				"skills/hello/SKILL.md":     skillMD("Greet."),
				"skills/setup/SKILL.md":     skillMD(`"Set it up."`),
				"skills/setup/reference.md": {Data: []byte("more")},
				"skills/README.md":          {Data: []byte("not a skill")},
				"skills/.hidden/SKILL.md":   skillMD("Hidden."),
			},
			want: []Skill{{Folder: "hello", Name: "hello", Description: "Greet."}, {Folder: "setup", Name: "hello-setup", Description: "Set it up."}},
		},
		{
			name:   "a folded description is one line",
			plugin: "p",
			fs:     fstest.MapFS{"skills/x/SKILL.md": {Data: []byte("---\nname: x\ndescription: >\n  Two\n  lines.\n---\n")}},
			want:   []Skill{{Folder: "x", Name: "p-x", Description: "Two lines."}},
		},
		{
			name:   "missing folder",
			plugin: "p", fs: fstest.MapFS{"plugin.json": {}},
			issues: []string{"skills: the folder skills is not in the package"},
		},
		{
			name:   "empty folder",
			plugin: "p", fs: fstest.MapFS{"skills/notes.md": {}},
			issues: []string{"skills: skills has no folder with a SKILL.md"},
		},
		{
			name:   "bad skills are left out, the rest kept",
			plugin: "p",
			fs: fstest.MapFS{
				"skills/ok/SKILL.md":        skillMD("Fine."),
				"skills/nomd/other.md":      {},
				"skills/nofront/SKILL.md":   {Data: []byte("# Title\n")},
				"skills/nodesc/SKILL.md":    {Data: []byte("---\nname: x\n---\n")},
				"skills/Upper/SKILL.md":     skillMD("Bad name."),
				"skills/claude/SKILL.md":    skillMD("Reserved."),
				"skills/long/SKILL.md":      skillMD(strings.Repeat("x", 501)),
				"skills/link/SKILL.md":      skillMD("Has a link."),
				"skills/link/out":           {Mode: os.ModeSymlink, Data: []byte("../../..")},
				"skills/a/b/c/d/e/SKILL.md": skillMD("Deep."),
			},
			want: []Skill{{Folder: "ok", Name: "p-ok", Description: "Fine."}},
			issues: []string{
				`skills: skills/Upper: its name would be "p-Upper" has to be lower-case letters, digits and single hyphens`,
				"skills: skills/a: no SKILL.md",
				`skills: skills/claude: its name would be "p-claude" contains "claude", which a skill's name may not`,
				"skills: skills/link: out is a link: a skill's files are copied, links are not",
				"skills: skills/long: SKILL.md: its description is longer than 500 characters",
				"skills: skills/nodesc: SKILL.md has no description: Claude decides when to use a skill by it",
				"skills: skills/nofront: SKILL.md has no frontmatter (--- then description: … then ---)",
				"skills: skills/nomd: no SKILL.md",
			},
		},
		{
			name:   "a name over Claude Code's limit",
			plugin: strings.Repeat("p", 60),
			fs:     fstest.MapFS{"skills/setup/SKILL.md": skillMD("Long.")},
			issues: []string{`skills: skills/setup: its name would be "` + strings.Repeat("p", 60) + `-setup" is longer than 64 characters`},
		},
		{
			name:   "at most ten",
			plugin: "p", fs: many,
			issues: []string{"skills: more than 10 skills; only the first 10 by folder name are used"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, issues := Read(tt.fs, "skills", tt.plugin)
			if tt.name == "at most ten" {
				if len(got) != 10 || got[9].Folder != "j" {
					t.Errorf("got %d skills, last %+v", len(got), got[len(got)-1])
				}
			} else if !slices.Equal(got, tt.want) {
				t.Errorf("skills %+v, want %+v", got, tt.want)
			}
			if !slices.Equal(issues, tt.issues) {
				t.Errorf("issues\n%q\nwant\n%q", issues, tt.issues)
			}
		})
	}
}

func TestRename(t *testing.T) {
	tests := []struct{ name, in, want string }{
		{"replaces", "---\nname: old\ndescription: d\n---\nbody\n", "---\nname: new\ndescription: d\n---\nbody\n"},
		{"adds", "---\ndescription: d\n---\nbody", "---\nname: new\ndescription: d\n---\nbody"},
		{"a block scalar name", "---\nname: >\n  old\n  name\ndescription: d\n---\n", "---\nname: new\ndescription: d\n---\n"},
		{"CRLF and a BOM", "\xef\xbb\xbf---\r\nname: old\r\ndescription: d\r\n---\r\nbody\r\n", "---\nname: new\ndescription: d\n---\nbody\n"},
		{"leaves a nested name", "---\nmetadata:\n  name: keep\ndescription: d\n---\n", "---\nname: new\nmetadata:\n  name: keep\ndescription: d\n---\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := Rename([]byte(tt.in), "new")
			if err != nil || string(got) != tt.want {
				t.Errorf("got %q %v, want %q", got, err, tt.want)
			}
		})
	}
	if _, err := Rename([]byte("no front"), "x"); err == nil {
		t.Error("no error without frontmatter")
	}
}

func TestFiles(t *testing.T) {
	fsys := fstest.MapFS{
		"s/x/SKILL.md":        {Data: []byte("---\ndescription: d\n---\nB")},
		"s/x/reference/r.md":  {Data: []byte("R")},
		"s/other/SKILL.md":    {Data: []byte("---\ndescription: o\n---\n")},
		"plugin.json":         {},
		"s/x/scripts/run.sh":  {Data: []byte("#!/bin/sh"), Mode: 0o755},
		"s/x/assets/logo.svg": {Data: []byte("<svg/>")},
	}
	got, err := Files(fsys, "s", Skill{Folder: "x", Name: "p-x"})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"SKILL.md": "---\nname: p-x\ndescription: d\n---\nB", "reference/r.md": "R", "scripts/run.sh": "#!/bin/sh", "assets/logo.svg": "<svg/>",
	}
	if len(got) != len(want) {
		t.Fatalf("files %v", got)
	}
	for p, w := range want {
		if string(got[p]) != w {
			t.Errorf("%s = %q, want %q", p, got[p], w)
		}
	}
}

// tree is the files under dir by slash path, the markers left out.
func tree(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || d.Name() == fsx.PluginSkillMarker {
			return err
		}
		b, err := os.ReadFile(p)
		rel, _ := filepath.Rel(dir, p)
		out[filepath.ToSlash(rel)] = string(b)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestSync(t *testing.T) {
	one := func(plugin, name, text string) Want {
		return Want{Plugin: plugin, Name: name, Files: map[string][]byte{"SKILL.md": []byte(text)}}
	}
	tests := []struct {
		name string
		// before are earlier Syncs, then files written by others.
		before []Want
		others map[string]string
		want   []Want
		tree   map[string]string
		issues map[string][]string
	}{
		{
			name: "places", want: []Want{one("a", "a", "A"), one("a", "a-x", "X")},
			tree: map[string]string{"a/SKILL.md": "A", "a-x/SKILL.md": "X"},
		},
		{
			name: "replaces a changed one and removes one no longer wanted", before: []Want{one("a", "a", "A"), one("a", "a-x", "X"), one("b", "b", "B")},
			want: []Want{one("a", "a", "A2")},
			tree: map[string]string{"a/SKILL.md": "A2"},
		},
		{
			name: "leaves what is not a plugin's", others: map[string]string{"code-foundry/SKILL.md": "own", "mine/SKILL.md": "user", "a-x/SKILL.md": "user's"},
			want:   []Want{one("a", "a", "A"), one("a", "a-x", "X")},
			tree:   map[string]string{"a/SKILL.md": "A", "code-foundry/SKILL.md": "own", "mine/SKILL.md": "user", "a-x/SKILL.md": "user's"},
			issues: map[string][]string{"a": {"skills: /a-x is the name of a skill that is not this plugin's; rename the folder"}},
		},
		{
			name: "the plugin of the name has it", want: []Want{one("a", "a-x", "from a"), one("a-x", "a-x", "from a-x")},
			tree:   map[string]string{"a-x/SKILL.md": "from a-x"},
			issues: map[string][]string{"a": {"skills: /a-x is another plugin's skill; rename the folder"}},
		},
		{
			name: "moves a skill to another plugin", before: []Want{one("a", "a-x", "from a")},
			want: []Want{one("a-x", "a-x", "from a-x")},
			tree: map[string]string{"a-x/SKILL.md": "from a-x"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			target := filepath.Join(t.TempDir(), ".claude", "skills")
			if len(tt.before) > 0 {
				if _, err := Sync(target, tt.before); err != nil {
					t.Fatal(err)
				}
			}
			for p, text := range tt.others {
				f := filepath.Join(target, filepath.FromSlash(p))
				if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(f, []byte(text), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			issues, err := Sync(target, tt.want)
			if err != nil {
				t.Fatal(err)
			}
			if got := tree(t, target); len(got) != len(tt.tree) {
				t.Errorf("tree %v, want %v", got, tt.tree)
			} else {
				for p, w := range tt.tree {
					if got[p] != w {
						t.Errorf("%s = %q, want %q", p, got[p], w)
					}
				}
			}
			if len(issues) != len(tt.issues) {
				t.Errorf("issues %q, want %q", issues, tt.issues)
			}
			for p, w := range tt.issues {
				if !slices.Equal(issues[p], w) {
					t.Errorf("issues of %s %q, want %q", p, issues[p], w)
				}
			}
			if _, err := os.Stat(filepath.Join(filepath.Dir(target), ".plugin-skills")); !os.IsNotExist(err) {
				t.Errorf("staging left: %v", err)
			}
		})
	}
}

func TestSyncWritesOnlyWhatChanged(t *testing.T) {
	target := filepath.Join(t.TempDir(), "skills")
	w := Want{Plugin: "a", Name: "a", Files: map[string][]byte{"SKILL.md": []byte("A")}}
	if _, err := Sync(target, []Want{w}); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(filepath.Join(target, "a"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Sync(target, []Want{w}); err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(filepath.Join(target, "a"))
	if err != nil {
		t.Fatal(err)
	}
	if !os.SameFile(before, after) {
		t.Error("an unchanged skill was written again")
	}
}
