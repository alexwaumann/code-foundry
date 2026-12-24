package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
)

// folder is written in two parts, so that this file does not name a path into it.
const folder = "docs/" + "notes/"

func TestNotes(t *testing.T) {
	for _, tc := range []struct {
		name, file, text string
		want             []int
	}{
		{"a comment", "a.go", "package a\n\n// f is odd (" + folder + "x.md).\n// See " + folder + "y.md.", []int{3, 4}},
		{"a line that starts with it", "a.ts", "/**\n" + folder + "x.md has the rules\n*/", []int{2}},
		{"a name in backticks", "scripts/a.sh", "# `" + folder + "x.md`", []int{1}},
		{"a string that names it in a sentence", "a.go", `errors.New("see ` + folder + `x.md")`, []int{1}},
		{"a link from docs", "docs/a.md", "[why](" + "notes/x.md)", []int{1}},
		{"a link from a skill", ".claude/skills/a/SKILL.md", "[why](../../../" + folder + "x.md)", []int{1}},
		{"a note", folder + "x.md", "# X", []int{1}},
		{"the folder's name, without a file", "a.go", "// docs/notes is gone", nil},
		{"a sample path in a string", "a.test.ts", `expect(path).toBe("` + folder + `x.md")`, nil},
		{"another folder", "a.go", "// my" + folder + "x.md, plugins/a/" + folder + "x.md, release-notes/x.md", nil},
		{"a made-up diff", "gui/frontend/mock/patches.ts", "rename from " + folder + "x.md", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got []int
			for _, p := range notes(tc.file, []byte(tc.text)) {
				got = append(got, p.line)
			}
			if !slices.Equal(got, tc.want) {
				t.Errorf("lines %v, want %v", got, tc.want)
			}
		})
	}
}

// Files that git ignores or that are deleted are not read; one that is not added yet is.
func TestCheckNotesReadsWhatGitLists(t *testing.T) {
	root := t.TempDir()
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = root
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init", "-q")
	write(".gitignore", "ignored.txt\n")
	for _, name := range []string{"added.txt", "deleted.txt", "ignored.txt"} {
		write(name, "see "+folder+"x.md")
	}
	git("add", "added.txt", "deleted.txt")
	if err := os.Remove(filepath.Join(root, "deleted.txt")); err != nil {
		t.Fatal(err)
	}
	write("new.txt", "see "+folder+"x.md")
	found, err := checkNotes(root)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range found {
		got = append(got, p.file)
	}
	slices.Sort(got)
	if want := []string{"added.txt", "new.txt"}; !slices.Equal(got, want) {
		t.Errorf("found it in %v, want %v", got, want)
	}
}
