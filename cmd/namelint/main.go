// Command namelint finds the names that commands had before 1.0.0 wherever the repository still
// has one: the frontend and its mock, the skills and guides, the docs, the plugins, the e2e tests,
// the scripts. `make go-lint` runs it, from the repository's root. It prints a line for each, with
// the call to write instead (command.WhyGone), and exits with 1. A place that has to name the old
// one is listed in kept, with the reason.
package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// kept are the files, and the directories (with a "/" after them), that name old commands on
// purpose.
var kept = map[string]string{
	"internal/command/renamed.go":                                         "the table itself",
	"internal/command/all/testdata/":                                      "the names of 0.x",
	"gui/frontend/mock/gen/renamed.json":                                  "generated from the table",
	"gui/frontend/mock/gen/command-catalog.json":                          "generated: its texts are the commands', checked where they are written, and a result's fields (thread.checkouts) are no commands",
	"docs/PLUGIN-ACTIONS.md":                                              "the list says what each new name replaces",
	"docs/PLUGIN-INTERNAL.md":                                             "the list says what each new name replaces",
	"docs/PLUGIN-VIEWS.md":                                                "the decisions that led to the new names",
	"internal/db/migrations/":                                             "a merged migration is not edited",
	"CHANGELOG.md":                                                        "what was released had the old names",
	"internal/upgrade/":                                                   "a step turns what an earlier version left into what this one reads",
	"internal/store/notification/present.go":                              "a notification that an earlier version stored names the command it had then",
	"internal/store/notification/present_test.go":                         "the notifications that an earlier version stored",
	"internal/command/asks_earlier.go":                                    "a request that an earlier version stored names the command it had then",
	"internal/command/asks_earlier_test.go":                               "the requests that an earlier version stored",
	"internal/store/request/earlier_test.go":                              "what the user allowed under the names of an earlier version",
	"internal/store/plugin/earlier_names_test.go":                         "what a plugin of an earlier version reads",
	"internal/api/earlier_names_test.go":                                  "what a page of an earlier version reads",
	"internal/command/earlier_names_test.go":                              "what a script of an earlier version reads",
	"gui/frontend/mock/areas/earlierNames.test.ts":                        "what a page of an earlier version reads",
	"internal/skills/files/code-foundry-pages/reference/earlier-pages.md": "what an earlier page called, beside the call of now",
	"cmd/namelint/":                                                       "the lint's own examples",
	"gui/frontend/mock/areas/data.test.ts":                                "the mock's answer to a read by its name from before 1.0.0",
}

// otherThings are old names of commands that are also the name of something else, which keeps
// it: a word of theirs is no command where it is written with dots.
var otherThings = map[string]string{
	"ember.board": "the kind of Ember's tab (internal/layout identity.go), which saved layouts name",
}

// otherPrograms are old names that, typed with spaces and without code-foundry before them, are
// the command of another program, which keeps it.
var otherPrograms = map[string]string{
	"git worktree": "git's own: `git worktree add` is what the app runs to make a worktree",
}

func main() {
	current, err := currentNames()
	if err != nil {
		fail(err)
	}
	old := map[string]string{}
	for _, name := range command.OldNames() {
		// pr.checks was a command and is still a fact that a plugin's when clause reads
		// (pr.checks.provider, ...): a text cannot say which it means, and the fact is current.
		// file.search was a command and is now a page's read: the same holds.
		if _, read := pageapi.Lookup(name); !read && !slices.Contains(plugin.HostFactNames(), name) {
			old[name] = command.WhyGone(name)
		}
	}
	found, err := lint(".", newFinder(old, current))
	if err != nil {
		fail(err)
	}
	for _, line := range found {
		fmt.Println(line)
	}
	if len(found) > 0 {
		os.Exit(1)
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "namelint:", err)
	os.Exit(1)
}

// noWindows is an Emitter nothing listens to: the names are only read.
type noWindows struct{}

func (noWindows) Emit(*v1.UiIntent) int { return 0 }
func (noWindows) Windows() int          { return 0 }

func currentNames() ([]string, error) {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		return nil, err
	}
	var names []string
	for _, c := range reg.Declared() {
		names = append(names, c.Name)
	}
	return names, nil
}

// lint reads every file at root that git has or would add.
func lint(root string, f *finder) ([]string, error) {
	cmd := exec.Command("git", "ls-files", "-z", "--cached", "--others", "--exclude-standard")
	cmd.Dir = root
	list, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("git ls-files: %w", err)
	}
	var out []string
	for name := range strings.SplitSeq(strings.TrimRight(string(list), "\x00"), "\x00") {
		if isKept(name) {
			continue
		}
		at := filepath.Join(root, filepath.FromSlash(name))
		// A deleted file is still listed, and a link or a submodule has no text of its own.
		if info, err := os.Lstat(at); errors.Is(err, fs.ErrNotExist) || err == nil && !info.Mode().IsRegular() {
			continue
		}
		text, err := os.ReadFile(at)
		if err != nil {
			return nil, err
		}
		out = append(out, f.find(name, string(text))...)
	}
	return out, nil
}

func isKept(name string) bool {
	for k := range kept {
		if name == k || strings.HasSuffix(k, "/") && strings.HasPrefix(name, k) {
			return true
		}
	}
	return false
}
