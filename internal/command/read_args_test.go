package command_test

import (
	"slices"
	"strings"
	"testing"
	"unicode"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A command with the name of a read takes every argument of the read, by its flag's name, so that
// the window, a script and the command line read by name what a page reads.
func TestReadCommandsTakeTheReadsArguments(t *testing.T) {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Data: pageData(t, pageoptest.Deps()), Emitter: &commandtest.Emitter{}}); err != nil {
		t.Fatal(err)
	}
	flag := func(name string) string {
		var b strings.Builder
		for _, r := range name {
			if unicode.IsUpper(r) {
				b.WriteByte('-')
			}
			b.WriteRune(unicode.ToLower(r))
		}
		return b.String()
	}
	for _, op := range pageapi.Resources() {
		c, ok := reg.Get(op.Name)
		if !ok {
			continue
		}
		for _, f := range op.CallerArgs() {
			if !slices.ContainsFunc(c.Args, func(a command.ArgSpec) bool { return a.Name == flag(f.Name) }) {
				t.Errorf("%s takes no --%s, which its read takes", op.Name, flag(f.Name))
			}
		}
	}
}
