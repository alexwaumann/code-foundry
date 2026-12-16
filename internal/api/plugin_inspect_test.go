package api

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pack"
)

// Go through both registry verbs and the daemon's actual surface watch.
// Only the plugin and its operations are fakes.
func TestHeadlessPluginPage(t *testing.T) {
	const key = "demo/main/thread:s-1"
	frontend := &plugin.FrontendPage{Entry: "ui/index.html", Context: json.RawMessage(`{"threadId":"s-1"}`),
		Files: map[string]pack.Asset{"ui/index.html": {Data: []byte("private-file")}},
		Reads: []string{"thread.get"}, Commands: []string{"thread.pin"}, Events: []string{"threads"}, Actions: []string{"open-thread"}}
	for _, tc := range []struct {
		name  string
		flags map[string]string
		page  string
		want  []string
		fail  bool
	}{
		{"model", map[string]string{"model": "true"}, "", []string{`"model":{"threadId":"s-1"}`, `"kind":"frontend"`, `"arguments":{"thread.pin":["pinned"]}`, `"actions":["open-thread"]`, `"events":["threads"]`}, false},
		{"read", map[string]string{"read": "thread.get", "version": "7", "select": "name,id"}, "", []string{`"data":{"name":"ready"}`}, false},
		{"source", map[string]string{"snapshot": "threads"}, "", []string{`"data":[{"a":1},{"b":2}]`}, false},
		{"invoke", map[string]string{"invoke": "thread.pin", "args": `{"pinned":false}`}, "", []string{`"asked":true`, `"message":"approval pending"`}, false},
		{"navigate", map[string]string{"invoke": "surface.open", "args": `{"surface":"queue"}`}, "", []string{`"data":{"existing":true,"focused":false}`}, false},
		{"act", map[string]string{"invoke": "composer.stage", "args": `{"text":"a"}`}, "", []string{`"data":{"staged":false,"thread":"s-1"}`}, false},
		{"version changed", map[string]string{"invoke": "thread.pin", "version": "6"}, "", nil, true},
		{"inline", map[string]string{"model": "true"}, `{"page":{"key":"report","html":"private-html","title":"Report","actions":["retry"],"model":9007199254740993}}`, []string{`"kind":"inline"`, `"model":9007199254740993`, `"actions":["retry"]`}, false},
		{"packaged", map[string]string{"model": "true"}, `{"page":{"key":"compare","packaged":true,"model":[1,2]}}`, []string{`"kind":"packaged"`, `"model":[1,2]`, `"entry":"ui/compare.html"`, `"pageErrors":[{"message":"boom (ui/app.js:3:5)","failed":true,"count":2}]`}, false},
		{"requests", map[string]string{"model": "true"}, `{"page":{"key":"compare","packaged":true,"details":{"requests":["save"]}}}`, []string{`"requests":["save"]`}, false},
		{"request", map[string]string{"request": "save", "args": `{"count":0}`}, `{"page":{"key":"compare","packaged":true,"details":{"requests":["save"]}}}`, []string{`"request":"save"`, `"data":{"previous":2}`}, false},
		{"stale request", map[string]string{"request": "save", "version": "3"}, `{"page":{"key":"compare","packaged":true,"details":{"requests":["save"]}}}`, nil, true},
		{"native", map[string]string{"model": "true"}, `{"nodes":[]}`, nil, true},
		{"no direct host calls for executable", map[string]string{"read": "thread.get"}, `{"page":{"key":"page","packaged":true}}`, nil, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancel()
			s := plugintest.NewSurfaces()
			s.Available["demo/main"] = true
			h := NewPlugin(plugintest.New(bus.New())).WithSurfaces(s)
			reg := command.NewRegistry()
			if err := command.RegisterPluginSurface(reg, h); err != nil {
				t.Fatal(err)
			}
			view := &plugin.SurfaceView{Instance: key, Version: 7, PreferencesID: "private-binding", Frontend: frontend}
			if tc.page != "" {
				view.JSON = []byte(tc.page)
				view.Frontend = nil
				view.PageAssets = &plugin.PageAssets{Entry: "ui/compare.html"}
			}
			go func() {
				for s.Watches() == 0 {
					select {
					case <-ctx.Done():
						return
					case <-time.After(time.Millisecond):
					}
				}
				s.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive,
					PageErrors: []plugin.PageError{{Message: "boom (ui/app.js:3:5)", Failed: true, Count: 2}}}})
				s.Push(plugin.SurfaceUpdate{View: view})
			}()
			s.Call = func(_ context.Context, c plugin.FrontendCall) (plugin.FrontendResult, error) {
				if tc.fail || c.Instance != key || c.Version != 7 || c.Binding != view.PreferencesID {
					t.Fatalf("unexpected call: %+v", c)
				}
				var out plugin.FrontendResult
				if c.ReadOnly {
					if c.Command != "thread.get" || c.ArgsJSON != "{}" || !slices.Equal(c.Select, []string{"name", "id"}) {
						t.Fatal(c)
					}
					out.JSON = json.RawMessage(`{"name":"ready"}`)
				} else if c.Command == "surface.open" {
					if c.Interactive || c.ArgsJSON != `{"surface":"queue"}` {
						t.Fatal(c)
					}
					out.JSON = json.RawMessage(`{"existing":true,"focused":false}`)
				} else if c.Command == "composer.stage" {
					out.JSON = json.RawMessage(`{"staged":false,"thread":"s-1"}`)
				} else {
					if c.Command != "thread.pin" || c.ArgsJSON != `{"pinned":false}` {
						t.Fatal(c)
					}
					out.Asked, out.Message = true, "approval pending"
				}
				return out, nil
			}
			s.Snapshot = func(_ context.Context, k string, v uint64, binding, source string) ([]json.RawMessage, error) {
				if k != key || v != 7 || binding != view.PreferencesID || source != "threads" {
					t.Fatal(k, v, binding, source)
				}
				return []json.RawMessage{json.RawMessage(`{"a":1}`), json.RawMessage(`{"b":2}`)}, nil
			}
			s.Backend = func(_ context.Context, binding string, req pluginsdk.PageRequest) (json.RawMessage, error) {
				if binding != view.PreferencesID || req.Version != 7 || req.Instance != key || req.Name != "save" || string(req.Input) != `{"count":0}` {
					t.Fatal(binding, req)
				}
				return json.RawMessage(`{"previous":2}`), nil
			}
			verb := "plugin.surface"
			if tc.flags["invoke"] != "" || tc.flags["request"] != "" {
				verb = "plugin.act"
			}
			tc.flags["name"], tc.flags["surface"], tc.flags["thread"] = "demo", "main", "s-1"
			r, err := reg.Invoke(ctx, command.Context{Origin: command.OriginCLI}, verb, tc.flags)
			if (err != nil) != tc.fail {
				t.Fatalf("error %v, want failure %v", err, tc.fail)
			}
			if tc.fail {
				return
			}
			if refs := s.Refs(); len(refs) != 1 || !refs[0].Headless || refs[0].Context.ActiveThreadID != "s-1" {
				t.Fatalf("refs: %+v", refs)
			}
			raw, err := r.EncodeJSON()
			if err != nil || strings.Contains(raw+r.Message, "private-") {
				t.Fatalf("unexpected page data %s (%v)", raw, err)
			}
			for _, part := range append(tc.want, `"version":7`, `"instance":"demo/main/thread:s-1"`) {
				if !strings.Contains(raw, part) {
					t.Errorf("missing %s in %s", part, raw)
				}
			}
		})
	}
}
