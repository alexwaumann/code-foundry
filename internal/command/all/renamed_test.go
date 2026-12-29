package all_test

import (
	_ "embed"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
)

// names0 are the public commands of 0.x with their public arguments, one command to a line, as
// they were when 1.0.0's new names began. Threads, skills and scripts still have them, so the
// file is not written again.
//
//go:embed testdata/names-0.txt
var names0 string

func registry(t *testing.T) *command.Registry {
	t.Helper()
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		t.Fatal(err)
	}
	return reg
}

func hasArg(c command.Command, name string) bool {
	return slices.ContainsFunc(c.Args, func(a command.ArgSpec) bool { return a.Name == name })
}

// Every name of 0.x is still there, or calling it says what to call instead.
func TestOldNamesSayWhatTheyAreNow(t *testing.T) {
	reg := registry(t)
	for line := range strings.Lines(names0) {
		words := strings.Fields(line)
		name, args := words[0], words[1:]
		c, ok := reg.Get(name)
		if !ok {
			if command.WhyGone(name) == "" {
				t.Errorf("%s is no command any more: add what it is called now to renamed in internal/command/renamed.go, or why nothing took its place to gone", name)
			}
			continue
		}
		for _, arg := range args {
			if !hasArg(c, strings.TrimPrefix(arg, "--")) && command.WhyGone(name+" "+arg) == "" {
				t.Errorf("%s has no %s any more: add %q to renamed in internal/command/renamed.go with what it is called now, or to gone with why", name, arg, name+" "+arg)
			}
		}
	}
}

var placeholder = regexp.MustCompile(`<[^>]+>`)

// What the table says to call is there, and an old name is not.
func TestRenamedCallsExist(t *testing.T) {
	reg := registry(t)
	olds := command.OldNames()
	for i, old := range olds {
		if i > 0 && olds[i-1] == old {
			t.Errorf("%s is in both renamed and gone in internal/command/renamed.go, and only renamed's line is shown: keep the one that says what to do now", old)
		}
		name, arg, _ := strings.Cut(old, " --")
		if c, ok := reg.Get(name); ok && (arg == "" || hasArg(c, arg)) {
			t.Errorf("%s is in internal/command/renamed.go, and it is still there", old)
		}
		call, ok := command.Renamed(old)
		if !ok {
			continue
		}
		c, ok := reg.Get(command.CallName(call))
		if !ok {
			t.Errorf("%s is said to be `%s` now, which is no command", old, call)
			continue
		}
		if arg != "" {
			call += " <value>"
		}
		// --ask opens the command's dialog: an option of the call (command.Ask), not an argument.
		if c.Dialog != nil {
			call = strings.Replace(call, " --ask", "", 1)
		}
		var err error
		if !slices.ContainsFunc(fillers(c), func(v string) bool {
			_, err = command.ParseCall(c.Args, placeholder.ReplaceAllLiteralString(call, v))
			return err == nil
		}) {
			t.Errorf("%s is said to be `%s` now, which is no call of it: %v", old, call, err)
		}
	}
}

// fillers are values to try where a call has a <placeholder>. None stands for a flag that takes none,
// and "/x" for a path, which is absolute.
func fillers(c command.Command) []string {
	out := []string{"", "x", "1", "/x"}
	for _, a := range c.Args {
		out = append(out, a.Enum...)
	}
	return out
}
