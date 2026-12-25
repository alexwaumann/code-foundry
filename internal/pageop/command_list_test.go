package pageop_test

import (
	"context"
	"strings"
	"testing"
	"testing/synctest"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// command.list is the registry's commands, small unless one is named; what is internal only with
// all, and never to a page or a plugin.
func TestCommandList(t *testing.T) {
	d := deps()
	d.Commands = command.NewRegistry()
	run := func(context.Context, command.Context, command.Args) (command.Result, error) {
		return command.Result{}, nil
	}
	for _, c := range []command.Command{
		{Name: "a.do", Title: "Do A", Category: "A", Run: run, JSON: command.NoJSON, Confirm: "Do A?",
			Args: []command.ArgSpec{{Name: "id", Type: command.String, Required: true, Positional: true, Description: "Which"}, {Name: "force", Type: command.Bool}}},
		{Name: "a.list", Title: "List A", Category: "A", Run: run, ReadOnly: true, JSON: command.NoJSON},
		{Name: "a.window", Title: "Window A", Category: "A", Run: run, Internal: command.ForWindow, JSON: command.NoJSON},
	} {
		if err := d.Commands.Register(c); err != nil {
			t.Fatal(err)
		}
	}
	m := manager(t, d)
	names := func(l pageapi.Commands) string {
		var out []string
		for _, c := range l.Items {
			out = append(out, c.Name+":"+string(c.Kind)+":"+string(c.Internal))
		}
		return strings.Join(out, " ")
	}
	user, page := command.Asker{}, command.Asker{Outside: true}
	for _, tc := range []struct {
		args string
		by   command.Asker
		want string
	}{
		{`{}`, user, "a.do:action: a.list:read:"},
		{`{"kind":"read"}`, user, "a.list:read:"},
		{`{"all":true}`, user, "a.do:action: a.list:read: a.window:action:window"},
		{`{"all":true}`, page, "a.do:action: a.list:read:"},
		{`{"command":"a.window"}`, user, "a.window:action:window"},
		{`{"command":"a.window"}`, page, `invalid: there is no command "a.window" that a page or a plugin may call`},
		{`{"command":"a.nope"}`, user, `invalid: there is no command "a.nope"`},
		{`{"command":"a.list","kind":"action"}`, user, `invalid: a.list is not one of the actions`},
		{`{"menu":"thread"}`, user, "invalid: a thread's menu needs thread"},
		{`{"thread":"s-1"}`, user, "invalid: thread, repo and number name the item of a menu: give menu too"},
		{`{"menu":"pr","repo":"o/r","number":1,"all":true}`, user, "invalid: a menu offers the plugins' commands: not with command or all"},
	} {
		got := told(m.ReadData(t.Context(), plugin.DataCall{Resource: "command.list", Args: tc.args, By: tc.by}))
		if got[0] == '{' {
			got = names(value[pageapi.Commands](t, m.ReadData(t.Context(), plugin.DataCall{Resource: "command.list", Args: tc.args, By: tc.by})))
		}
		if !strings.HasPrefix(got, tc.want) {
			t.Errorf("%s by %+v: %s, want %s", tc.args, tc.by, got, tc.want)
		}
	}

	one := read[pageapi.Commands](t, m, "command.list", `{"command":"a.do"}`).Items[0]
	equal(t, "one in full", one, pageapi.Command{Name: "a.do", Title: "Do A", Kind: "action", Category: "A", Confirm: true,
		Args:   []pageapi.CommandArgument{{Name: "id", Type: "string", Description: "Which", Required: true, Positional: true, Values: []string{}}, {Name: "force", Type: "bool", Values: []string{}}},
		Result: []string{}})
	if small := read[pageapi.Commands](t, m, "command.list", `{}`).Items[0]; len(small.Args) != 0 || small.Description != "" {
		t.Errorf("the list has a command in full: %+v", small)
	}
}

// With menu it is what the plugin store's Menu gives for the thread or the pull request named,
// and a watch hears when that may be another: a plugin changed, or what its conditions read.
func TestCommandListMenu(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		store := plugintest.New(d.Bus)
		d.Plugins = func() pageop.Plugins { return pageop.Plugins{PluginServiceHandler: api.NewPlugin(store), Store: store} }
		threads := d.Threads.ThreadStore.(*threadtest.Fake)
		threads.Put(thread.Thread{ID: "s-a"})
		m := manager(t, d)
		hello := []pageapi.Command{{Name: "plugin.hello.greet-pr", Title: "Say Hello to Pull Request", Kind: "action", Category: "Hello", Plugin: "hello", Arg: "pr"}}
		pr := following(t, m, "command.list", `{"menu":"pr","repo":" O/R ","number":7}`)
		equal(t, "nothing offered", pr(), `{"items":[]}`)
		store.PutMenu("pr", "o/r#7", hello)
		equal(t, "a command offered", pr(), `{"items":[{"name":"plugin.hello.greet-pr","title":"Say Hello to Pull Request","kind":"action","category":"Hello","args":[],"result":[],"plugin":"hello","arg":"pr"}]}`)
		store.PutMenu("pr", "o/r#8", nil)
		equal(t, "another pull request's", pr(), "")

		th := following(t, m, "command.list", `{"menu":"thread","thread":"s-a"}`, "items.name")
		equal(t, "a thread", th(), `{"items":[]}`)
		store.PutMenu("thread", "s-a", []pageapi.Command{{Name: "plugin.hello.send", Kind: "action", Plugin: "hello", Arg: "thread"}})
		equal(t, "a thread's command", th(), `{"items":[{"name":"plugin.hello.send"}]}`)
		if read := read[pageapi.Commands](t, m, "command.list", `{"menu":"thread","thread":"s-a","kind":"read"}`); len(read.Items) != 0 {
			t.Errorf("a menu's reads: %+v", read.Items)
		}

		for args, want := range map[string]string{
			`{"menu":"thread","thread":"s-gone"}`:                      `not-found: no thread "s-gone"`,
			`{"menu":"thread","thread":"s-a","repo":"o/r","number":1}`: "invalid: a thread's menu is thread, not repo and number",
			`{"menu":"pr","thread":"s-a"}`:                             "invalid: a pull request's menu is repo with number, not thread",
			`{"menu":"pr","repo":"o/r"}`:                               "invalid: a pull request's menu needs repo, owner/name, with number",
			`{"menu":"pr","repo":"nope","number":3}`:                   "invalid",
		} {
			if got := told(m.ReadArtifactResource(t.Context(), "command.list", args)); !strings.HasPrefix(got, want) {
				t.Errorf("%s: %s, want %s", args, got, want)
			}
		}
	})
}
