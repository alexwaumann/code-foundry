package main

import (
	"strings"
	"testing"
)

func TestFind(t *testing.T) {
	f := newFinder(map[string]string{
		"pane.focus.left":  "`pane.focus.left` is now `pane.focus left`",
		"pane.focus.right": "`pane.focus.right` is now `pane.focus right`",
		"tab.next":         "`tab.next` is now `tab.focus next`",
		"view.help":        "`view.help` is now `help.open`",
		"git.worktree":     "`git.worktree` is now `worktree.list --worktree <worktree>`",
		"thread.send --id": "`thread.send --id` is now `thread.send --thread`",
	}, []string{"pane.focus", "tab.focus", "thread.send", "view.back"})
	for _, tc := range []struct {
		name, file, text string
		// says is a part of the message, "" for none.
		says string
	}{
		{"a string", "a.ts", `run("tab.next")`, "a.ts:1: `tab.next` is now `tab.focus next`"},
		{"a string in Go", "a.go", "x := \"\"\ny := \"tab.next\"", "a.go:2: "},
		{"a comment", "a.ts", "x(); // tab.next goes on", "`tab.next` is now"},
		{"a doc comment", "a.ts", " * As tab.next does.", "`tab.next` is now"},
		{"a field of a variable", "a.ts", "const n = tab.next;", ""},
		{"a method in a comment", "a.ts", "// calls tab.next()", ""},
		{"a longer name", "a.ts", `run("tab.next-one")`, ""},
		{"a name inside another", "a.ts", `run("my.tab.next")`, ""},
		{"prose", "a.md", "Press it, or run tab.next.", "`tab.next` is now"},
		{"a command line", "a.md", "`code-foundry view help --json`", "`view.help` is now"},
		{"a command line without the program", "a.go", "x := \"see `view help`\"", "`view.help` is now"},
		{"a command line that is typed as before", "a.md", "`code-foundry pane focus left --json`", ""},
		{"a command line with the new name", "a.md", "`code-foundry tab focus next`", ""},
		{"a new call that begins like the old name", "a.md", "`pane.focus left`", ""},
		{"a keybinding", "a.toml", `"keybindings.tab.next" = "cmd+j"`, "`tab.next` is now"},
		{"a name put together", "a.ts", "run(`pane.focus.${dir}`)", "no command begins with `pane.focus.` any more"},
		{"the beginning of a name", "a.ts", `name.startsWith("pane.focus.")`, "no command begins with `pane.focus.`"},
		{"a beginning that other names have", "a.ts", `name.startsWith("view.")`, ""},
		{"the end of a sentence", "a.md", "It is a pane.focus.", ""},
		{"an old argument", "a.md", "`code-foundry thread send --id t-1 hi`", "`thread.send --id` is now"},
		{"the argument of another command", "a.md", "`thread.send` and `terminal.kill --id`", ""},
		{"a template literal of prose", "a.ts", "throw new Error(`view help is gone: ${x}`)", ""},
		{"a raw string of prose", "a.go", "x := `view help is gone`", ""},
		{"a command line in a template literal", "a.ts", "say(`run \\`view help\\` again`)", "`view.help` is now"},
		{"a command line in a quoted string", "a.ts", "say(\"run `view help` again\")", "`view.help` is now"},
		{"a command line in a comment of code", "a.ts", "x(); // `view help` shows it", "`view.help` is now"},
		{"another program's command", "a.go", "// runs `git worktree add` first", ""},
		{"that command of ours", "a.md", "`code-foundry git worktree --project p`", "`git.worktree` is now"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := strings.Join(f.find(tc.file, tc.text), "\n")
			if tc.says == "" && got != "" || !strings.Contains(got, tc.says) {
				t.Errorf("find(%q) = %q, want %q", tc.text, got, tc.says)
			}
		})
	}
}
