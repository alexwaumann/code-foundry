package plugin

import (
	"maps"
	"testing"
)

func TestPluginCommand(t *testing.T) {
	for name, want := range map[string]bool{
		"plugin.demo.hello": true, "plugin.demo.run.again": true, "plugin.demo.show.board": true,
		// The host's own verbs, of two segments or a reserved first one.
		"plugin.open": false, "plugin.new": false, "plugin.secrets.list": false, "plugin.menu.run": false,
		"thread.send": false, "plugins.demo.hello": false,
	} {
		if PluginCommand(name) != want {
			t.Errorf("PluginCommand(%q) = %v", name, !want)
		}
	}
}

func TestPageCommandArgs(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want map[string]string
	}{
		{"", map[string]string{}},
		// What cf.run has always taken: null and an empty list are left out, a list of numbers or
		// booleans is one line each.
		{`{"dryRun":true,"count":3,"tags":["a","b"],"none":[],"gone":null,"ids":[1,2.5],"flags":[true,false]}`,
			map[string]string{"dry-run": "true", "count": "3", "tags": "a\nb", "ids": "1\n2.5", "flags": "true\nfalse"}},
		{`{"text":"two\nlines"}`, map[string]string{"text": "two\nlines"}},
		{`[]`, nil}, {`null`, nil}, {`{} {}`, nil}, {`{"a":{"b":"c"}}`, nil}, {`{"a":[["x"]]}`, nil}, {`{"a":["x\ny"]}`, nil}, {`{"a":[null]}`, nil}, {`{"a":[{}]}`, nil},
	} {
		got, _, err := pageCommandArgs("plugin.demo.hello", tc.raw)
		if (err != nil) != (tc.want == nil) || (tc.want != nil && !maps.Equal(got, tc.want)) {
			t.Errorf("%s: %v %v, want %v", tc.raw, got, err, tc.want)
		}
	}
	_, a, _ := pageCommandArgs("x", `{"b":"1","a":"2"}`)
	_, b, _ := pageCommandArgs("x", `{"a":"2","b":"1"}`)
	if a != b {
		t.Errorf("the same call has two keys: %s %s", a, b)
	}
}
