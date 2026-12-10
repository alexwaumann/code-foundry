package fsx

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestWriteRefusesGitDir: no write lands in a repository's git directory, by any path to
// it, forced or not, and Lookup and Editable refuse it as Write does.
func TestWriteRefusesGitDir(t *testing.T) {
	h := newWriteHome(t)
	for _, d := range []string{"proj/.git/hooks", "proj/sub/.git", "gitdir-elsewhere"} {
		if err := os.MkdirAll(h.at(d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	config := h.file(h.at("proj/.git/config"), "[core]\n", 0o644)
	h.file(h.at("proj/.git/hooks/pre-commit"), "#!/bin/sh\n", 0o755)
	h.file(h.at("proj/.gitignore"), "bin/\n", 0o644)
	h.file(h.at("proj/main.go"), "package main\n", 0o644)
	if err := os.MkdirAll(h.at("wt"), 0o755); err != nil {
		t.Fatal(err)
	}
	h.file(h.at("wt/.git"), "gitdir: ../proj/.git/worktrees/wt\n", 0o644)
	h.link(h.at("gitdir-elsewhere"), h.at("proj/sub/.git/linked"))
	if err := os.MkdirAll(h.at("other"), 0o755); err != nil {
		t.Fatal(err)
	}
	h.link(h.at("gitdir-elsewhere"), h.at("other/.git"))
	h.link(config, h.at("proj/config-link"))

	tests := []struct {
		name, base, path string
		force, create    bool
		refused          bool
	}{
		{name: "config, forced", base: h.at("proj"), path: ".git/config", force: true, refused: true},
		{name: "a hook, forced", path: h.at("proj/.git/hooks/pre-commit"), force: true, refused: true},
		{name: "a new hook", path: h.at("proj/.git/hooks/post-commit"), create: true, refused: true},
		{name: "config against a baseline", path: config, refused: true},
		{name: "a worktree's .git file", path: h.at("wt/.git"), force: true, refused: true},
		{name: "a nested repository", path: h.at("proj/sub/.git/HEAD"), create: true, refused: true},
		{name: "another spelling", base: h.at("proj"), path: ".GIT/config", force: true, refused: true},
		{name: "through ..", base: h.at("proj/sub"), path: "../.git/config", force: true, refused: true},
		{name: "a symlink into it", path: h.at("proj/config-link"), force: true, refused: true},
		{name: "a .git that is a symlink", path: h.at("other/.git/HEAD"), create: true, refused: true},
		{name: "a .gitignore", path: h.at("proj/.gitignore"), force: true},
		{name: "a source file", path: h.at("proj/main.go"), force: true},
		{name: "a new file beside .git", path: h.at("proj/.gitattributes"), create: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := WriteRequest{BaseDir: tt.base, Path: tt.path, Contents: []byte("x"), Force: tt.force, Create: tt.create}
			_, werr := h.w.Write(req)
			_, lerr := h.w.Lookup(req)
			_, eerr := h.w.Editable(tt.base, tt.path)
			for verb, err := range map[string]error{"Write": werr, "Lookup": lerr, "Editable": eerr} {
				switch {
				case tt.refused && !errors.Is(err, ErrInvalidArgument):
					t.Errorf("%s(%s) = %v, want ErrInvalidArgument", verb, tt.path, err)
				case tt.refused && !strings.Contains(err.Error(), "is Git's own data (.git), which cannot be edited"):
					t.Errorf("%s(%s) = %q, want the git folder named", verb, tt.path, err)
				case !tt.refused && err != nil:
					t.Errorf("%s(%s) = %v, want no error", verb, tt.path, err)
				}
			}
		})
	}
	for _, p := range []string{config, h.at("wt/.git")} {
		if b, _ := os.ReadFile(p); string(b) == "x" {
			t.Errorf("%s was written", p)
		}
	}
	if _, err := os.Stat(filepath.Join(h.at("gitdir-elsewhere"), "HEAD")); err == nil {
		t.Error("a file was made through a .git symlink")
	}
}

func TestInGitDir(t *testing.T) {
	tests := []struct {
		path string
		want bool
	}{
		{"/Users/a/proj/.git", true},
		{"/Users/a/proj/.git/config", true},
		{"/Users/a/proj/.Git/hooks/pre-push", true},
		{"/Users/a/.git/HEAD", true},
		{"/Users/a/proj/.gitignore", false},
		{"/Users/a/proj/x.git/config", false},
		{"/Users/a/proj/git/config", false},
		{"/Users/a/proj/main.go", false},
	}
	for _, tt := range tests {
		if got := inGitDir(tt.path); got != tt.want {
			t.Errorf("inGitDir(%q) = %v, want %v", tt.path, got, tt.want)
		}
	}
}
