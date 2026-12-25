package pageop_test

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// withPlugins is a manager whose operations read the plugins of the fake.
func withPlugins(t *testing.T) (*plugin.Manager, *plugintest.Fake) {
	t.Helper()
	d := deps()
	store := plugintest.New(d.Bus)
	d.Plugins = func() pageop.Plugins { return pageop.Plugins{PluginServiceHandler: api.NewPlugin(store), Store: store} }
	return manager(t, d), store
}

// The list of all and that of one have the same record, and a watch of one hears only of it.
func TestPluginRecord(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m, store := withPlugins(t)
		demo := plugin.Plugin{Name: "demo", Manifest: pluginsdk.Manifest{DisplayName: "Demo", Version: "1.2.3"}, State: plugin.StateRunning, Enabled: true, LastError: "was slow", StartedAt: time.Unix(1000, 0)}
		store.Put(demo)
		list := read[pageapi.Plugins](t, m, "plugin.list", `{}`)
		ones := read[pageapi.Plugins](t, m, "plugin.list", `{"plugin":" demo "}`)
		if len(list.Items) != 1 || len(ones.Items) != 1 {
			t.Fatalf("plugins = %+v, %+v", list.Items, ones.Items)
		}
		one := ones.Items[0]
		equal(t, "plugin.list of one", one, list.Items[0])
		if one.Version != "1.2.3" || one.State != "running" || one.StartedAt.Unix() != 1000 {
			t.Errorf("record = %+v", one)
		}
		update := following(t, m, "plugin.list", `{"plugin":"demo"}`, "items.updateVersion", "items.state")
		equal(t, "at first", update(), `{"items":[{"state":"running"}]}`)
		demo.LastError = "was slow again"
		store.Put(demo)
		equal(t, "another field", update(), "")
		store.Put(plugin.Plugin{Name: "other"})
		equal(t, "another plugin", update(), "")
		store.Remove("demo")
		equal(t, "removed", update(), `not-found: no plugin "demo"`)
		store.Put(demo)
		equal(t, "installed again", update(), `{"items":[{"state":"running"}]}`)
		// The environment is read apart: who does not select it is not woken when one is pushed.
		store.PutEnvironment(plugin.Environment{Plugin: "demo", Env: map[string]string{"A": "b"}})
		equal(t, "an environment pushed", update(), "")
		env := following(t, m, "plugin.list", `{"plugin":"demo"}`, "items.environment.variables")
		equal(t, "with the environment", env(), `{"items":[{"environment":{"variables":["A"]}}]}`)
		store.PutEnvironment(plugin.Environment{Plugin: "demo", Env: map[string]string{"A": "b", "C": "d"}})
		equal(t, "another pushed", env(), `{"items":[{"environment":{"variables":["A","C"]}}]}`)
	})
}

// The environment says which variables there are. Their values can be tokens, and the plugin's
// secrets are nowhere, not by name either.
func TestPluginReadsGiveNoSecret(t *testing.T) {
	m, store := withPlugins(t)
	store.Put(plugin.Plugin{Name: "demo", State: plugin.StateRunning})
	store.PutSecret("demo", "github-key-name")
	store.PutEnvironment(plugin.Environment{Plugin: "demo", Env: map[string]string{"ZED": "v4lue-one", "API_TOKEN": "v4lue-two"}, PathPrepend: []string{"/bin"}})
	got := read[pageapi.Plugins](t, m, "plugin.list", `{"plugin":"demo"}`)
	equal(t, "environment", got.Items[0].Environment, &pageapi.PluginEnvironment{
		Plugin: "demo", Variables: []string{"API_TOKEN", "ZED"}, PathPrepend: []string{"/bin"}, AddDirs: []string{}, Issues: []string{},
	})
	all := ""
	for op, args := range map[string]string{
		"plugin.list": `{}`, "plugin.logs": `{"plugin":"demo"}`,
	} {
		res := told(m.ReadArtifactResource(t.Context(), op, args))
		if !strings.HasPrefix(res, "{") {
			t.Errorf("%s: %s", op, res)
		}
		all += res
	}
	for _, secret := range []string{"v4lue", "github-key-name"} {
		if strings.Contains(all, secret) {
			t.Errorf("%s is in %s", secret, all)
		}
	}
	equal(t, "an unknown plugin's", told(m.ReadArtifactResource(t.Context(), "plugin.list", `{"plugin":"nope"}`)), `not-found: no plugin "nope"`)
}

func logLines(from, to int) (out []plugin.LogLine) {
	for i := from; i <= to; i++ {
		out = append(out, plugin.LogLine{Seq: uint64(i), Time: time.Unix(int64(i), 0), Source: "stderr", Text: fmt.Sprint("line ", i)})
	}
	return out
}

func TestPluginLogIsReadInParts(t *testing.T) {
	m, store := withPlugins(t)
	store.Put(plugin.Plugin{Name: "demo", LogPath: "/logs/demo.log"})
	store.AddLog("demo", logLines(1, 900)...)
	long := logLines(901, 1000)
	for i := range long {
		long[i].Text = strings.Repeat("x", 8<<10)
	}
	store.Put(plugin.Plugin{Name: "long"})
	store.AddLog("long", long...)
	for _, tc := range []struct {
		args          string
		first, last   int32
		before, after string
	}{
		{`{"plugin":"demo"}`, 701, 900, "701", ""},
		{`{"plugin":"demo","limit":10}`, 891, 900, "891", ""},
		{`{"plugin":"demo","limit":1000}`, 1, 900, "", ""},
		{`{"plugin":"demo","limit":10,"before":"891"}`, 881, 890, "881", "890"},
		{`{"plugin":"demo","limit":10,"before":"6"}`, 1, 5, "", "5"},
		{`{"plugin":"demo","limit":10,"before":"2000"}`, 891, 900, "891", ""}, // from before the daemon started again
		{`{"plugin":"demo","before":"1"}`, 0, 0, "", ""},
		{`{"plugin":"demo","limit":10,"after":"880"}`, 881, 890, "881", "890"},
		{`{"plugin":"demo","limit":10,"after":"895"}`, 896, 900, "896", ""},
		{`{"plugin":"demo","after":"900"}`, 0, 0, "", ""},
		{`{"plugin":"long"}`, 937, 1000, "937", ""}, // 64 lines of 8 KiB
	} {
		got := read[pageapi.PluginLog](t, m, "plugin.logs", tc.args)
		first, last := int32(0), int32(0)
		if n := len(got.Items); n > 0 {
			first, last = got.Items[0].Seq, got.Items[n-1].Seq
		}
		if first != tc.first || last != tc.last || got.Before != tc.before || got.After != tc.after {
			t.Errorf("%s: lines %d to %d, before %q, after %q, want %d to %d, %q, %q", tc.args, first, last, got.Before, got.After, tc.first, tc.last, tc.before, tc.after)
		}
	}
}

// before and after go one at a time, and only as plugin.logs gave them.
func TestPluginLogRefusesOtherCursors(t *testing.T) {
	m, store := withPlugins(t)
	store.Put(plugin.Plugin{Name: "demo"})
	for _, args := range []string{`{"plugin":"demo","before":"5","after":"2"}`, `{"plugin":"demo","before":"x"}`, `{"plugin":"demo","after":"0"}`} {
		if got := m.ReadData(t.Context(), plugin.DataCall{Resource: "plugin.logs", Args: args}); plugin.ReadErrorCode(got.Err) != pageapi.Invalid {
			t.Errorf("%s: %v, want invalid", args, got.Err)
		}
	}
}

// A watch of a log gives the newest lines, not every one by itself, and goes on when the
// plugin is installed again.
func TestPluginLogIsWatched(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m, store := withPlugins(t)
		ctx, leave := context.WithCancel(t.Context())
		defer leave()
		ch, err := m.WatchData(ctx, plugin.DataCall{Resource: "plugin.logs", Args: `{"plugin":"demo","limit":2}`, Select: []string{"items.seq"}})
		if err != nil {
			t.Fatal(err)
		}
		want := func(when, value string) {
			t.Helper()
			time.Sleep(time.Second)
			synctest.Wait()
			got := ""
			select {
			case res := <-ch:
				got = told(res)
			default:
			}
			if got != value {
				t.Errorf("%s: %q, want %q", when, got, value)
			}
		}
		want("no such plugin", `not-found: no plugin "demo"`)
		store.Put(plugin.Plugin{Name: "demo"})
		want("installed", `{"items":[]}`)
		store.AddLog("demo", logLines(1, 3)...)
		want("three lines", `{"items":[{"seq":2},{"seq":3}]}`)
		store.Put(plugin.Plugin{Name: "demo", Enabled: true})
		want("turned on", "")

		// A busy log: 500 lines in a second are some ten values.
		values := 0
		for i := range 500 {
			store.AddLog("demo", logLines(i+4, i+4)...)
			time.Sleep(2 * time.Millisecond)
			synctest.Wait()
			select {
			case <-ch:
				values++
			default:
			}
		}
		if values < 5 || values > 12 {
			t.Errorf("%d values in a second", values)
		}
		store.Remove("demo")
		want("removed", `not-found: no plugin "demo"`)
		store.Put(plugin.Plugin{Name: "demo"})
		store.AddLog("demo", logLines(504, 504)...)
		want("installed again", `{"items":[{"seq":503},{"seq":504}]}`)
		equal(t, "readers of the log", store.Follows("demo"), 1)
		leave()
		synctest.Wait()
		equal(t, "after the page left", store.Follows("demo"), 0)
	})
}

// A plugin made for a newer protocol can declare what this one has no words for. Its record
// leaves that out and keeps the rest, so the list of every plugin still reads.
func TestForeignPluginRecord(t *testing.T) {
	m, store := withPlugins(t)
	store.Put(plugin.Plugin{Name: "later", State: plugin.StateIncompatible, NeedsUpdate: plugin.NeedsAppUpdate, Enabled: true,
		LastError: "Later 3.0.0 was made for a newer Code Foundry: update Code Foundry to use it",
		Manifest: pluginsdk.Manifest{DisplayName: "Later", Version: "3.0.0", Protocol: 3,
			Commands: []pluginsdk.CommandSpec{
				{Name: "greet", Title: "Greet", Args: []pluginsdk.ArgSpec{{Name: "who"}}},
				{Name: "pick", Title: "Pick", Args: []pluginsdk.ArgSpec{{Name: "where", Type: "place"}}},
			},
			Surfaces: []pluginsdk.SurfaceSpec{
				{ID: "board", Title: "Board", Scope: pluginsdk.ScopeProject},
				{ID: "dock", Title: "Dock", Scope: "dock"},
			},
			Wakes: []pluginsdk.WakeSpec{
				{Name: "done", Title: "Done"},
				{Name: "late", Title: "Late", Args: []pluginsdk.WakeArgSpec{{Name: "at", Type: "moment"}}},
			},
		}})
	store.Put(plugin.Plugin{Name: "now", State: plugin.StateRunning, Manifest: pluginsdk.Manifest{Version: "1.0.0"}})
	list := read[pageapi.Plugins](t, m, "plugin.list", `{}`)
	if len(list.Items) != 2 {
		t.Fatalf("plugins = %+v", list.Items)
	}
	later := list.Items[0]
	names := func(n int, name func(int) string) string {
		var out []string
		for i := range n {
			out = append(out, name(i))
		}
		return strings.Join(out, ",")
	}
	if later.Name != "later" || later.Version != "3.0.0" || later.State != "incompatible" || later.NeedsUpdate != "app" || !strings.Contains(later.Error, "update Code Foundry") ||
		names(len(later.Commands), func(i int) string { return later.Commands[i].Name }) != "plugin.later.greet" ||
		names(len(later.Surfaces), func(i int) string { return later.Surfaces[i].ID }) != "board" ||
		names(len(later.Wakes), func(i int) string { return later.Wakes[i].Name }) != "done" {
		t.Errorf("record = %+v", later)
	}
}

// One plugin whose manifest has a word nobody knows is refused, and its record says why: the
// list of every plugin still reads.
func TestMisspelledPluginRecord(t *testing.T) {
	for _, tt := range []struct {
		word string
		mf   pluginsdk.Manifest
	}{
		{"surface scope", pluginsdk.Manifest{Surfaces: []pluginsdk.SurfaceSpec{{ID: "main", Title: "Main", Scope: "globl"}}}},
		{"command argument", pluginsdk.Manifest{Commands: []pluginsdk.CommandSpec{{Name: "go", Title: "Go", Args: []pluginsdk.ArgSpec{{Name: "who", Type: "strin"}}}}}},
		{"wake argument", pluginsdk.Manifest{Wakes: []pluginsdk.WakeSpec{{Name: "done", Title: "Done", Args: []pluginsdk.WakeArgSpec{{Name: "at", Type: "strin"}}}}}},
	} {
		t.Run(tt.word, func(t *testing.T) {
			m, store := withPlugins(t)
			tt.mf.Version, tt.mf.Protocol = "0.1.0", pluginsdk.ProtocolVersion
			store.Put(plugin.Plugin{Name: "bad", State: plugin.StateFailed, Enabled: true, LastError: "manifest: unknown word", Manifest: tt.mf})
			store.Put(plugin.Plugin{Name: "good", State: plugin.StateRunning, Manifest: pluginsdk.Manifest{Version: "1.0.0"}})
			list := read[pageapi.Plugins](t, m, "plugin.list", `{}`)
			if len(list.Items) != 2 || list.Items[0].State != "failed" || list.Items[0].Error != "manifest: unknown word" || list.Items[1].Name != "good" {
				t.Errorf("plugins = %+v", list.Items)
			}
		})
	}
}

// plugin.menu is what the plugin store's Menu gives for the thread or the pull request named,
// and a watch hears when that may be another: a plugin changed, or what its conditions read.
func TestPluginMenuRead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		store := plugintest.New(d.Bus)
		d.Plugins = func() pageop.Plugins { return pageop.Plugins{PluginServiceHandler: api.NewPlugin(store), Store: store} }
		threads := d.Threads.ThreadStore.(*threadtest.Fake)
		threads.Put(thread.Thread{ID: "s-a"})
		m := manager(t, d)
		hello := []pageapi.PluginMenuGroup{{Plugin: "hello", DisplayName: "Hello", Commands: []pageapi.PluginMenuCommand{
			{Name: "plugin.hello.greet-pr", Title: "Say Hello to Pull Request", Arg: "pr", Available: true},
		}}}
		pr := following(t, m, "plugin.menu", `{"repo":" O/R ","number":7}`)
		equal(t, "nothing offered", pr(), `{"items":[]}`)
		store.PutMenu("pr", "o/r#7", hello)
		equal(t, "a command offered", pr(), `{"items":[{"plugin":"hello","displayName":"Hello","commands":[{"name":"plugin.hello.greet-pr","title":"Say Hello to Pull Request","confirm":false,"arg":"pr","available":true}]}]}`)
		store.PutMenu("pr", "o/r#8", nil)
		equal(t, "another pull request's", pr(), "")

		th := following(t, m, "plugin.menu", `{"thread":"s-a"}`, "items.commands.name")
		equal(t, "a thread", th(), `{"items":[]}`)
		store.PutMenu("thread", "s-a", []pageapi.PluginMenuGroup{{Plugin: "hello", DisplayName: "Hello", Commands: []pageapi.PluginMenuCommand{{Name: "plugin.hello.send", Arg: "thread", Available: true}}}})
		equal(t, "a thread's command", th(), `{"items":[{"commands":[{"name":"plugin.hello.send"}]}]}`)

		for args, want := range map[string]string{
			`{"thread":"s-gone"}`:                      `not-found: no thread "s-gone"`,
			`{"thread":"s-a","repo":"o/r","number":1}`: "invalid: give thread, or repo with number, not both",
			`{}`:                         "invalid: give thread, or repo with number",
			`{"repo":"o/r"}`:             "invalid: a pull request is repo, owner/name, with number",
			`{"repo":"nope","number":3}`: "invalid",
		} {
			if got := told(m.ReadArtifactResource(t.Context(), "plugin.menu", args)); !strings.HasPrefix(got, want) {
				t.Errorf("%s: %s, want %s", args, got, want)
			}
		}
	})
}

// plugin.menu.run names a plugin's command and a thread that there is, or a pull request.
func TestPluginMenuRunArgs(t *testing.T) {
	d := deps()
	d.Threads.ThreadStore.(*threadtest.Fake).Put(thread.Thread{ID: "s-a"})
	m := manager(t, d)
	for _, raw := range []string{
		`{"command":"thread.archive","thread":"s-a"}`, `{"command":"plugin.hello.send","thread":"s-gone"}`,
		`{"command":"plugin.hello.send"}`, `{"command":"plugin.hello.send","thread":"s-a","repo":"o/r","number":1}`,
	} {
		if _, err := m.ArtifactAction("plugin.menu.run", raw, "a file", false); err == nil {
			t.Errorf("%s: no error", raw)
		}
	}
	for _, raw := range []string{`{"command":"plugin.hello.send","thread":"s-a"}`, `{"command":"plugin.hello.greet-pr","repo":"O/R","number":7}`} {
		if _, err := m.ArtifactAction("plugin.menu.run", raw, "a file", false); err != nil {
			t.Errorf("%s: %v", raw, err)
		}
	}
}
