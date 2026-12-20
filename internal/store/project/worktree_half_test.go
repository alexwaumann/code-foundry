package project

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// halfRunner has another git in the middle of adding a worktree when the first command that
// starts with line runs. That git goes on once the command has ended, unless it has died.
type halfRunner struct {
	ExecRunner
	line atomic.Pointer[string] // nil: none does yet
	dies bool
	once sync.Once
	saw  error // what the command said
}

func (r *halfRunner) Run(ctx context.Context, dir string, args ...string) (out []byte, err error) {
	run := func() { out, err = r.ExecRunner.Run(ctx, dir, args...) }
	if line := r.line.Load(); line == nil || !strings.HasPrefix(strings.Join(args, " "), *line) {
		run()
		return out, err
	}
	first := false
	r.once.Do(func() {
		first = true
		entry := filepath.Join(dir, ".git", "worktrees", "half")
		write := func(name, text string) {
			if err := os.WriteFile(filepath.Join(entry, name), []byte(text), 0o600); err != nil {
				panic(err)
			}
		}
		if err := os.MkdirAll(entry, 0o700); err != nil {
			panic(err)
		}
		write("locked", "initializing")
		write("gitdir", filepath.Join(filepath.Dir(dir), "half", ".git")+"\n")
		write("HEAD", strings.Repeat("0", 40)+"\n")
		write("commondir", "")
		run()
		r.saw = err
		if !r.dies {
			write("commondir", "../..\n")
		}
	})
	if !first {
		run()
	}
	return out, err
}

func TestGitDuringAWorktreeAdd(t *testing.T) {
	ctx := context.Background()
	add := func(branch string) func(*Git, string) error {
		return func(g *Git, id string) error {
			_, err := g.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: id, Branch: branch, BaseRef: "main"})
			return err
		}
	}
	for name, tt := range map[string]struct {
		line     string
		dies     bool
		do       func(g *Git, id string) error
		branches string // the ones there are afterwards
	}{
		"a worktree of a new branch": {line: "worktree add", do: add("new"), branches: "main new old"},
		"a worktree of a branch":     {line: "worktree add", do: add("old"), branches: "main old"},
		"a branch deleted": {line: "branch -D", branches: "main", do: func(g *Git, id string) error {
			_, err := g.DeleteBranch(ctx, DeleteBranchOptions{ProjectID: id, Branch: "old", Force: true})
			return err
		}},
		"the worktrees read": {line: "worktree list", branches: "main old", do: func(g *Git, id string) error { return g.Refresh(ctx, id) }},
		// Nor does git delete the branch that it has made by then.
		"one that never ends, and a worktree": {line: "worktree add", dies: true, do: add("new"), branches: "main new old"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			git(t, f.project, "branch", "-q", "old")
			r := &halfRunner{dies: tt.dies}
			h := startHarness(t, "", Options{Runner: r})
			p, err := h.store.Register(ctx, f.project)
			if err != nil {
				t.Fatal(err)
			}
			r.line.Store(&tt.line)
			err = tt.do(h.store, p.ID)
			if r.saw == nil || !strings.Contains(r.saw.Error(), "commondir") {
				t.Fatalf("git did not mind: %v", r.saw)
			}
			if tt.dies != (err != nil) {
				t.Errorf("it ends with %v", err)
			}
			if tt.dies {
				if err := os.RemoveAll(filepath.Join(f.project, ".git", "worktrees", "half")); err != nil {
					t.Fatal(err)
				}
			}
			if got := strings.Join(strings.Fields(git(t, f.project, "for-each-ref", "--format=%(refname:short)", "refs/heads")), " "); got != tt.branches {
				t.Errorf("branches %q, want %q", got, tt.branches)
			}
		})
	}
}
