package daemontest

import (
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

var stories = map[string][]Action{"projects": projects, "moved": movedFolder, "threads": threads, "app": app, "ember": emberStory, "window": window, "removal": removal, "deletion": deletion}

// TestActions runs what needs no GitHub. PullRequests has the rest, which
// internal/store/gh.TestPullRequestActions runs, where the fake GitHub is.
func TestActions(t *testing.T) {
	for _, name := range slices.Sorted(maps.Keys(stories)) {
		t.Run(name, func(t *testing.T) { Run(t, nil, stories[name]) })
	}
}

// When an action of a page resolves, all that the page watches shows what it changed. The
// stories of actions.go run the actions and hold the page to that. This test keeps an action
// from being left out: each command that is not read-only and each action of
// pluginsdk/pageapi is in a story, in elsewhere or in nothing (list_test.go), once.
func TestEveryActionIsListed(t *testing.T) {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, c := range reg.Declared() {
		if !c.ReadOnly {
			found[c.Name] = true
		}
	}
	for _, op := range pageapi.Operations() {
		if op.Kind == pageapi.Action {
			found[op.Name] = true
		}
	}
	run := slices.Concat(slices.Collect(maps.Values(stories))...)
	watch := func(name string) error { _, err := pageapi.Resource(name, true); return err }
	for _, problem := range unlisted(found, slices.Concat(run, PullRequests), elsewhere, nothing, watch, hasTest) {
		t.Error(problem)
	}
}

// What nobody watches shows no missing update.
func TestEveryResourceIsWatched(t *testing.T) {
	for _, op := range pageapi.Resources() {
		if op.Watch && !slices.ContainsFunc(watched, func(call string) bool { return resource(call) == op.Name }) {
			t.Errorf("%s is new: add it to watched in actions.go, and to the Changes of the actions that then fail", op.Name)
		}
	}
}

type noWindows struct{}

func (noWindows) Emit(*v1.UiIntent) int { return 0 }
func (noWindows) Windows() int          { return 0 }

// hasTest reports whether there is a test "internal/daemon.TestActions".
func hasTest(name string) error {
	dir, test, _ := strings.Cut(name, ".")
	files, err := filepath.Glob(filepath.Join("..", "..", "..", dir, "*_test.go"))
	if err != nil {
		return err
	}
	for _, file := range files {
		if text, err := os.ReadFile(file); err != nil || strings.Contains(string(text), "\nfunc "+test+"(t ") {
			return err
		}
	}
	return errors.New("there is no test " + name)
}

func unlisted(found map[string]bool, run []Action, elsewhere []covered, nothing map[reason]string, watch, test func(name string) error) []string {
	var problems []string
	report := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }
	in := map[string][]string{}
	changes := func(names, resources string) {
		if strings.TrimSpace(resources) == "" {
			report("%s names no resource that it changes. If there is none, take it out and name it in nothing", names)
		}
		for _, name := range strings.Fields(resources) {
			if err := watch(name); err != nil {
				report("%s: %v", names, err)
			}
		}
	}
	for _, a := range run {
		if !slices.Contains(in[a.Name], "the stories") {
			in[a.Name] = append(in[a.Name], "the stories")
		}
		changes(a.Name, a.Changes+" "+a.Later)
	}
	for _, c := range elsewhere {
		for _, name := range strings.Fields(c.names) {
			in[name] = append(in[name], "elsewhere")
		}
		changes(c.names, c.changes)
		if c.needs == "" || c.tests == "" {
			report("elsewhere: %s says not what it needs or which test covers it", c.names)
		}
		for _, name := range strings.Fields(c.tests) {
			if err := test(name); err != nil {
				report("elsewhere: %s: %v", c.names, err)
			}
		}
	}
	for why, names := range nothing {
		for _, name := range strings.Fields(names) {
			in[name] = append(in[name], string(why))
		}
	}
	for name := range found {
		switch at := in[name]; len(at) {
		case 1:
		case 0:
			report("%s is new. Run it in a story of internal/daemon/daemontest/actions.go, with the resources it changes. "+
				"If it cannot run there, name it in elsewhere of list_test.go with the test that covers it, and if it changes no public data, under the reason in nothing", name)
		default:
			slices.Sort(at)
			report("%s is listed %d times: %s", name, len(at), strings.Join(at, ", "))
		}
	}
	for name, at := range in {
		if !found[name] {
			report("%s is gone, or only reads: take it out of %s", name, strings.Join(at, ", "))
		}
	}
	slices.Sort(problems)
	return problems
}

func TestUnlisted(t *testing.T) {
	only := func(names ...string) func(string) error {
		return func(name string) error {
			if !slices.Contains(names, name) {
				return errors.New("no " + name)
			}
			return nil
		}
	}
	found := map[string]bool{"a.add": true, "a.get": true, "a.open": true}
	add, get, open := []Action{{Name: "a.add", Changes: "a.list"}, {Name: "a.add", Later: "a.list"}}, []covered{{"a.get", "a network", "a.list", "a.TestGet"}}, map[reason]string{windows: "a.open"}
	tests := []struct {
		name      string
		run       []Action
		elsewhere []covered
		nothing   map[reason]string
		want      string // in the one problem, or none
	}{
		{"all listed", add, get, open, ""},
		{"new", nil, get, open, "a.add is new"},
		{"gone", add, get, map[reason]string{windows: "a.open a.old"}, "a.old is gone, or only reads: take it out of windows"},
		{"twice", add, get, map[reason]string{windows: "a.open a.add"}, "a.add is listed 2 times: the stories, windows"},
		{"changes nothing", []Action{{Name: "a.add"}}, get, open, "a.add names no resource"},
		{"no such resource", []Action{{Name: "a.add", Later: "b.list"}}, get, open, "a.add: no b.list"},
		{"no such resource elsewhere", add, []covered{{"a.get", "a network", "b.list", "a.TestGet"}}, open, "a.get: no b.list"},
		{"no such test", add, []covered{{"a.get", "a network", "a.list", "a.TestOld"}}, open, "a.get: no a.TestOld"},
		{"no test", add, []covered{{"a.get", "a network", "a.list", ""}}, open, "says not what it needs or which test"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := unlisted(found, tc.run, tc.elsewhere, tc.nothing, only("a.list"), only("a.TestGet"))
			if tc.want == "" && len(got) != 0 || tc.want != "" && (len(got) != 1 || !strings.Contains(got[0], tc.want)) {
				t.Errorf("problems = %q, want one with %q", got, tc.want)
			}
		})
	}
}

func TestListed(t *testing.T) {
	before := map[string]string{"a.get": `{"n":1}`, "a.list": `[1]`}
	tests := []struct {
		name       string
		a          Action
		reply, end map[string]string
		want       string // in the one problem, or none
	}{
		{"as listed", Action{Changes: "a.get a.list"}, map[string]string{"a.get": `{"n":2}`, "a.list": `[2]`}, map[string]string{"a.get": `{"n":2}`, "a.list": `[2]`}, ""},
		{"later", Action{Changes: "a.get", Later: "a.get a.list"}, map[string]string{"a.get": `{"n":2}`, "a.list": `[1]`}, map[string]string{"a.get": `{"n":3}`, "a.list": `[2]`}, ""},
		{"later came at once", Action{Later: "a.get"}, map[string]string{"a.get": `{"n":2}`, "a.list": `[1]`}, map[string]string{"a.get": `{"n":2}`, "a.list": `[1]`}, ""},
		{"not there in time", Action{Changes: "a.get", Later: "a.get"}, before, map[string]string{"a.get": `{"n":2}`, "a.list": `[1]`}, "Changes has a.get"},
		{"never", Action{Later: "a.get"}, before, before, "Later has a.get"},
		{"not listed", Action{Changes: "a.get"}, map[string]string{"a.get": `{"n":2}`, "a.list": `[2]`}, map[string]string{"a.get": `{"n":2}`, "a.list": `[2]`}, "it changed a.list: add it to Changes"},
		{"not all in time", Action{Changes: "a.get"}, map[string]string{"a.get": `{"n":2}`, "a.list": `[1]`}, map[string]string{"a.get": `{"n":3}`, "a.list": `[1]`}, "a.get changed after the action had resolved"},
		{"only a time", Action{Changes: "a.list"}, map[string]string{"a.get": `{"n":1,"fetchedAt":"x"}`, "a.list": `[2]`}, map[string]string{"a.get": `{"n":1,"fetchedAt":"y"}`, "a.list": `[2]`}, ""},
		{"no longer watched", Action{Changes: "a.list"}, map[string]string{"a.list": `[2]`}, map[string]string{"a.list": `[2]`}, ""},
		{"not declared", Action{Name: "thread.rename", Changes: "a.list"}, map[string]string{"a.get": `{"n":1}`, "a.list": `[2]`}, map[string]string{"a.get": `{"n":1}`, "a.list": `[2]`}, "it changed a.list, which thread.rename does not declare: add it to its changes in pluginsdk/pageapi"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := listed(tc.a, before, tc.reply, tc.end)
			if tc.want == "" && len(got) != 0 || tc.want != "" && (len(got) != 1 || !strings.Contains(got[0], tc.want)) {
				t.Errorf("problems = %q, want one with %q", got, tc.want)
			}
		})
	}
}

func TestWaitsForNothing(t *testing.T) {
	// The bell with a card, as before the action, and then without it.
	const card, none = `{"items":[{"id":"n"}],"unseen":1,"closed":{"items":[]}}`, `{"items":[],"unseen":0,"closed":{"items":[{"id":"n"}]}}`
	tests := []struct {
		name, until, reply string
		want               bool
	}{
		{"still to come", `a.list has "items":[],"unseen":`, card, false},
		{"in another list all along", `a.list has "items":[]`, card, true},
		{"there before, and something changed", `a.list has "items":[]`, none, false},
		{"another", `a.list has another "id"`, card, false},
		{"of what the action made", `a.get {"id":"b"} has "id"`, card, false},
		{"lacks what is still there", `a.list lacks "unseen":1`, card, false},
		{"lacked it all along", `a.list lacks "id":"m"`, card, true},
		{"lacked it before, and something changed", `a.list lacks "id":"m"`, none, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := waitsForNothing(tc.until, map[string]string{"a.list": card}, map[string]string{"a.list": tc.reply}); got != tc.want {
				t.Errorf("%s: %v, want %v", tc.until, got, tc.want)
			}
		})
	}
}
