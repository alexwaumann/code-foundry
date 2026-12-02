package command_test

import (
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// Every arg the CLI reads from @<path> or - says so in the same words, and none says it
// another way: agents read the old "(@file: from a file, ...)" as a prefix and typed
// @file:/tmp/msg.md.
func TestFileOrStdinArgsSayFileInput(t *testing.T) {
	f := newFixture(t)
	for _, l := range f.reg.List(command.Context{}, true) {
		c, _ := f.reg.Get(l.Name)
		for _, a := range c.Args {
			has := strings.Contains(a.Description, command.FileInput)
			if a.FileOrStdin != has {
				t.Errorf("%s --%s: FileOrStdin %v, description %q", c.Name, a.Name, a.FileOrStdin, a.Description)
			}
			if strings.Contains(a.Description, "@file") {
				t.Errorf("%s --%s: description says @file: %q", c.Name, a.Name, a.Description)
			}
		}
	}
}

// Long text an agent writes to a file first can be passed as @<path>.
func TestLongTextArgsTakeFileInput(t *testing.T) {
	f := newFixture(t)
	for _, tt := range []struct{ cmd, arg string }{
		{"thread.report", "summary"},
		{"thread.report", "data"},
		{"thread.ask", "question"},
		{"thread.ask", "assuming"},
		{"thread.send", "text"},
		{"thread.new", "prompt"},
		{"pr.create", "body"},
		{"pr.comment", "body"},
		{"pr.review", "body"},
		{"memory.add", "text"},
	} {
		c, ok := f.reg.Get(tt.cmd)
		if !ok {
			t.Errorf("%s is not registered", tt.cmd)
			continue
		}
		found := false
		for _, a := range c.Args {
			if a.Name == tt.arg {
				found = true
				if !a.FileOrStdin {
					t.Errorf("%s --%s does not take @<path> or -", tt.cmd, tt.arg)
				}
			}
		}
		if !found {
			t.Errorf("%s has no --%s", tt.cmd, tt.arg)
		}
	}
}
