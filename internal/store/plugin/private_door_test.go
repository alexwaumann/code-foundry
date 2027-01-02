package plugin_test

import (
	"context"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/plugins"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A plugin that ships with the app is an example of what any plugin can do, so it has no
// operation of its own. Its pages and everybody else's get the same list, and that list is
// pageapi's.
func TestBundledPluginsHaveNoPrivateDoor(t *testing.T) {
	ctx := t.Context()
	names := append(appCommands(t), "app.private")
	for _, op := range pageapi.Operations() {
		names = append(names, op.Name)
	}
	slices.Sort(names)
	names = slices.Compact(names)
	dirs, err := fs.ReadDir(plugins.Bundled, "bundled")
	if err != nil {
		t.Fatal(err)
	}
	var now atomic.Int64 // moved between calls, for the limit of calls a second
	now.Store(time.Now().UnixNano())
	e := bundledEnv(t)
	e.opts.Bundled = plugins.Bundled
	e.opts.Now = func() time.Time { return time.Unix(0, now.Load()) }
	e.opts.Facts = &fakeFacts{
		threads:   map[string]plugin.ThreadFacts{"s-1": {ID: "s-1", ProjectID: "p-1"}},
		checkouts: map[string]string{"/wt/one": "p-1"},
	}
	m := e.start()
	for _, d := range dirs {
		if !d.IsDir() {
			continue
		}
		original, ok := m.Snapshot().Plugin(d.Name())
		if !ok || original.Installed == nil || original.Installed.Kind != plugin.KindBundled {
			t.Fatalf("%s is not bundled: %+v", d.Name(), original)
		}
		copied := d.Name() + "-copy"
		if _, err := m.CopyBundled(ctx, d.Name(), copied, ""); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{d.Name(), copied} {
			if _, err := m.Enable(ctx, name, true); err != nil {
				t.Fatal(err)
			}
			e.waitState(name, plugin.StateRunning)
		}
		for _, surface := range original.Manifest.Surfaces {
			bundled, b := e.doors(d.Name(), surface)
			ordinary, o := e.doors(copied, surface)
			if !slices.Equal(b, o) {
				t.Errorf("%s %s: the page that ships with the app may use\n%v\nand the same page installed by a user\n%v", d.Name(), surface.ID, b, o)
			}
			if !slices.Equal(b, declared(surface.Scope)) {
				t.Errorf("%s %s: the page may use %v, which is not what pageapi declares", d.Name(), surface.ID, b)
			}
			for _, name := range names {
				for _, read := range []bool{true, false} {
					now.Add(int64(time.Second))
					if b, o := e.admits(bundled, name, read), e.admits(ordinary, name, read); b != o || b != slices.Contains(declared(surface.Scope), door(name, read)) {
						t.Errorf("%s %s: %s (read %v) is open to the bundled page: %v, and to an installed one: %v", d.Name(), surface.ID, name, read, b, o)
					}
				}
			}
		}
	}
}

// appCommands are the names of every command the app has, as make mockgen lists them for the
// mock. The registry of these tests has a few made up ones.
func appCommands(t *testing.T) []string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "gui", "frontend", "mock", "gen", "commands.json"))
	if err != nil {
		t.Fatal(err)
	}
	var list struct{ Commands []struct{ Name string } }
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, c := range list.Commands {
		names = append(names, c.Name)
	}
	if !slices.Contains(names, "thread.unread") || !slices.Contains(names, "pr.merge") {
		t.Fatalf("%d commands, and not the app's", len(names))
	}
	return names
}

func door(name string, read bool) string {
	if read {
		return "read " + name
	}
	return "run " + name
}

// declared is every operation that pageapi opens to the page of any plugin.
func declared(scope pageapi.PluginScope) []string {
	var out []string
	for _, op := range pageapi.Operations() {
		switch {
		case op.Needs == pageapi.LinkedThread && scope != pluginsdk.ScopeThread:
		case op.Needs == pageapi.OwnFile && scope != pluginsdk.ScopeFile:
		default:
			out = append(out, door(op.Name, op.Kind == pageapi.Read))
		}
	}
	slices.Sort(out)
	return out
}

// doors opens a plugin's page and is what it was told it may use.
func (e *env) doors(name string, surface pluginsdk.SurfaceSpec) (plugin.FrontendCall, []string) {
	e.t.Helper()
	ctx, cancel := context.WithCancel(e.t.Context())
	e.t.Cleanup(cancel)
	ref := plugin.SurfaceRef{Plugin: name, Surface: surface.ID}
	switch surface.Scope {
	case pluginsdk.ScopeThread:
		ref.Context = command.Context{ActiveThreadID: "s-1"}
	case pluginsdk.ScopePR:
		ref.Target = "pr:acme/app#1"
	case pluginsdk.ScopeFile:
		ref.Target = "file:" + filepath.Join(e.t.TempDir(), "a.txt")
	case pluginsdk.ScopeWorktree:
		ref.Target = "worktree:/wt/one"
	case pluginsdk.ScopeProject:
		ref.Target = "project:p-1"
	case pluginsdk.ScopeWorkspace:
		ref.Target = "workspace:w-1"
	}
	key, ch, err := e.m.WatchSurface(ctx, ref)
	if err != nil {
		e.t.Fatal(err)
	}
	w := &watcher{t: e.t, key: key, ch: ch, cancel: cancel}
	v := w.view("the page", func(v *plugin.SurfaceView) bool { return v.Frontend != nil })
	var out []string
	for _, read := range v.Reads {
		out = append(out, door(read, true))
	}
	for _, run := range v.Commands {
		out = append(out, door(run, false))
	}
	slices.Sort(out)
	return plugin.FrontendCall{Instance: key, Binding: v.PreferencesID, Version: v.Version}, out
}

// admits reports whether the daemon takes a call of the page, whatever it makes of it: the
// arguments are no object, so that no call does anything.
func (e *env) admits(page plugin.FrontendCall, name string, read bool) bool {
	e.t.Helper()
	page.Command, page.ReadOnly, page.ArgsJSON = name, read, "[]"
	_, err := e.m.CallFrontend(e.t.Context(), page)
	if err == nil {
		e.t.Fatalf("%s ran without arguments", name)
	}
	return !strings.Contains(err.Error(), "this page cannot run")
}

var (
	// pageCallPattern is a call of an operation by its name, as pages write it.
	pageCallPattern = regexp.MustCompile("\\b(?:view\\.(read|watch|invoke)|(useResource))\\s*(?:<[^()]*>)?\\(\\s*[\"'`]([^\"'`]+)[\"'`]")
	// dottedPattern is any string that has the form of an operation's name: pages also keep
	// names in tables and variables. A file's name has the same form, and the path of a field.
	dottedPattern = regexp.MustCompile("[\"'`]([a-z][a-z-]*(?:\\.[a-z][A-Za-z-]*)+)[\"'`]")
	fileSuffixes  = []string{".js", ".mjs", ".ts", ".tsx", ".css", ".html", ".json", ".md", ".svg", ".png"}
)

// undeclared is what a file of a page uses that pageapi does not declare, and a read used as
// an action or the reverse.
func undeclared(file, source string) []string {
	kinds, fields := map[string]pageapi.Operation{}, map[string]bool{}
	for _, op := range pageapi.Operations() {
		kinds[op.Name] = op
		if op.Kind == pageapi.Read {
			for _, path := range op.Paths() {
				fields[path] = true
			}
		}
	}
	var out []string
	for _, call := range pageCallPattern.FindAllStringSubmatch(source, -1) {
		method, name := call[1]+call[2], call[3]
		op, ok := kinds[name]
		switch {
		case !ok,
			(method != "invoke") != (op.Kind == pageapi.Read),
			(method == "watch" || method == "useResource") && !op.Watch:
			out = append(out, method+" "+name)
		}
	}
	if strings.HasSuffix(file, ".md") { // also has the app's commands, in prose
		return out
	}
	for _, literal := range dottedPattern.FindAllStringSubmatch(source, -1) {
		name := literal[1]
		isFile := slices.ContainsFunc(fileSuffixes, func(suffix string) bool { return strings.HasSuffix(name, suffix) })
		// Finder's bundle id is a value that file.open-in takes as its app. "log.level" is the key of
		// a line's level in the JSON logs that ECS loggers write, which the file viewer reads. A
		// "keybindings." key is the setting of a command's chord, a value that settings.get takes,
		// as the file viewer reads Save File's to show it on its Save button.
		chord := strings.HasPrefix(name, "keybindings.")
		if _, ok := kinds[name]; !ok && !isFile && !fields[name] && !chord && name != pageapi.Finder && name != "log.level" {
			out = append(out, name)
		}
	}
	return out
}

// The plugins that ship with the app, the examples and the pages of the skills use declared
// operations alone, so that what they show is what any page can do.
func TestShippedPagesUseDeclaredOperations(t *testing.T) {
	repo := os.DirFS(filepath.Join("..", "..", ".."))
	for _, root := range []string{"plugins/bundled", "plugins/examples", "internal/skills/files/code-foundry-plugin"} {
		calls := 0
		err := fs.WalkDir(repo, root, func(file string, d fs.DirEntry, err error) error {
			switch {
			case err != nil:
				return err
			case d.IsDir() && (d.Name() == "node_modules" || d.Name() == "dist"):
				return fs.SkipDir
			case d.IsDir() || !slices.Contains([]string{".js", ".ts", ".tsx", ".html", ".md"}, filepath.Ext(file)) || strings.HasSuffix(file, ".d.ts"):
				return nil
			}
			source, err := fs.ReadFile(repo, file)
			if err != nil {
				return err
			}
			calls += len(pageCallPattern.FindAll(source, -1))
			for _, use := range undeclared(file, string(source)) {
				t.Errorf("%s: %q is no such operation in pluginsdk/pageapi. A page has no other way into the app: declare it for every page, or leave it out", file, use)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if calls == 0 {
			t.Errorf("no page under %s calls anything: does this test still know how pages call?", root)
		}
	}
}

// The test above finds what it looks for.
func TestUndeclared(t *testing.T) {
	for source, want := range map[string][]string{
		`view.invoke("pr.merge", target)`:                                nil,
		`import { merge } from "./merge.js"; "style.css"; "pdf.min.mjs"`: nil,
		`view.invoke("app.secret", {})`:                                  {"invoke app.secret", "app.secret"},
		"useResource<Detail>(\n  'pr.private', null)":                    {"useResource pr.private", "pr.private"},
		`const commands = { merge: "pr.merge.now" };`:                    {"pr.merge.now"},
		`view.read("pr.merge", target)`:                                  {"read pr.merge"},
		`useResource("pr.list", {}, ["account.login"])`:                  nil,
		`useResource("pr.list", {}, ["account.token"])`:                  {"account.token"},
		`view.read("account.login", {})`:                                 {"read account.login"},
		`view.invoke("pr.get", target)`:                                  {"invoke pr.get"},
		`view.watch("pr.image", target, show)`:                           {"watch pr.image"},
		`view.read("worktree.list", { project })`:                        nil,
		"view.read(`terminal.read`, { id })":                             {"read terminal.read", "terminal.read"},
		`view.request("set-count", { count: 42 }, { signal })`:           nil,
		`const label = "e.g. a word"; const version = "1.2"`:             nil,
	} {
		if got := undeclared("ui/app.js", source); !slices.Equal(got, want) {
			t.Errorf("%s: %v, want %v", source, got, want)
		}
	}
	if got := undeclared("pages.md", "`code-foundry \"thread.new\"`"); got != nil {
		t.Errorf("prose: %v", got)
	}
}
