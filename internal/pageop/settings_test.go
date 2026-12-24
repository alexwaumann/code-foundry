package pageop_test

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/settings/settingstest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// secretSettings have a setting that holds a secret, which none of the app's does so far.
type secretSettings struct {
	codefoundryv1connect.UnimplementedSettingsServiceHandler
	value string
}

func (s secretSettings) GetSchema(context.Context, *connect.Request[v1.GetSettingsSchemaRequest]) (*connect.Response[v1.GetSettingsSchemaResponse], error) {
	return connect.NewResponse(&v1.GetSettingsSchemaResponse{Fields: []*v1.SettingField{
		{Key: "key", Type: v1.SettingType_SETTING_TYPE_STRING, DefaultValue: "", Secret: true}, {Key: "theme", Type: v1.SettingType_SETTING_TYPE_ENUM},
	}}), nil
}

func (s secretSettings) Get(context.Context) (*v1.SettingsSnapshot, error) {
	return &v1.SettingsSnapshot{
		Values: map[string]string{"key": s.value, "theme": "dark"},
		Issues: []*v1.SettingIssue{{Key: "key", Message: `"` + s.value + `" is too short`}, {Key: "theme", Message: "odd"},
			{Key: "plugins.registries", Message: `registry "https://me:pass@example.com/i.json?token=tok": no credentials`}},
	}, nil
}

// A setting that holds a secret says whether it is set, and no read gives what it is.
func TestASecretSettingStaysHidden(t *testing.T) {
	for value, set := range map[string]string{"hunter2": `"set":true`, "": ""} {
		d := deps()
		d.Settings = secretSettings{value: value}
		m := manager(t, d)
		got := ""
		for _, args := range []string{`{}`, `{"keys":["key"]}`} {
			got += told(m.ReadArtifactResource(t.Context(), "settings.get", args)) + "\n"
		}
		if value != "" && strings.Contains(got, value) {
			t.Errorf("the secret is in %s", got)
		}
		want := `"hidden":true,"page":"","section":"","replaced":[]`
		if set != "" {
			want += "," + set
		}
		for _, w := range []string{want + "}", `"value":"dark"}`, `"message":"this value is not allowed"`, `"message":"odd"`, `"message":"registry \"https://example.com/i.json\": no credentials"`} {
			if !strings.Contains(got, w) {
				t.Errorf("%q: no %s in %s", value, w, got)
			}
		}
	}
}

// fewSettings are settings that a test changes. (The real store watches a file, which a test
// with a clock of its own cannot wait for.)
type fewSettings struct {
	codefoundryv1connect.UnimplementedSettingsServiceHandler
	bus    *bus.Bus
	mu     sync.Mutex
	values map[string]string
}

func (s *fewSettings) set(key, value string) {
	s.mu.Lock()
	s.values[key] = value
	s.mu.Unlock()
	bus.Publish(s.bus, settings.Changed{})
}

func (s *fewSettings) GetSchema(context.Context, *connect.Request[v1.GetSettingsSchemaRequest]) (*connect.Response[v1.GetSettingsSchemaResponse], error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := &v1.GetSettingsSchemaResponse{}
	for _, k := range slices.Sorted(maps.Keys(s.values)) {
		out.Fields = append(out.Fields, &v1.SettingField{Key: k, Title: "The " + k, Type: v1.SettingType_SETTING_TYPE_STRING})
	}
	return connect.NewResponse(out), nil
}

func (s *fewSettings) Get(context.Context) (*v1.SettingsSnapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return &v1.SettingsSnapshot{Values: maps.Clone(s.values)}, nil
}

// A page that watches one setting hears of no other, and one that asks for a key nobody has
// hears when a command brings it.
func TestSettingsByKey(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		store := &fewSettings{bus: d.Bus, values: map[string]string{"dark": "ember", "scheme": "system"}}
		d.Settings = store
		m := manager(t, d)
		one := following(t, m, "settings.get", `{"keys":["scheme"]}`, "items.key", "items.value")
		two := following(t, m, "settings.get", `{"keys":["scheme"," dark ","scheme"]}`, "items.key", "items.value")
		later := following(t, m, "settings.get", `{"keys":["key.run"]}`, "items.key", "items.value")
		schema := following(t, m, "settings.get", `{"keys":["key.run"]}`, "items.key", "items.title")
		equal(t, "one", one(), `{"items":[{"key":"scheme","value":"system"}]}`)
		equal(t, "two", two(), `{"items":[{"key":"dark","value":"ember"},{"key":"scheme","value":"system"}]}`)
		equal(t, "no such key", later(), `not-found: no setting "key.run"`)
		equal(t, "nor what it is", schema(), `not-found: no setting "key.run"`)

		store.set("dark", "nord")
		equal(t, "another setting", one(), "")
		equal(t, "one of two", two(), `{"items":[{"key":"dark","value":"nord"},{"key":"scheme","value":"system"}]}`)
		store.set("key.run", "cmd+j")
		equal(t, "its command came", later(), `{"items":[{"key":"key.run","value":"cmd+j"}]}`)
		equal(t, "what it is", schema(), `{"items":[{"key":"key.run","title":"The key.run"}]}`)
	})
}

// Every setting has a value, and is given as the settings page shows it.
func TestSettingsMatchTheirSchema(t *testing.T) {
	d := deps()
	store, err := settingstest.New(t.Context(), t.TempDir(), bus.New(), []settings.CommandInfo{{Name: "demo.run", Title: "Run"}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	d.Settings = api.NewSettings(store)
	m := manager(t, d)
	all := read[pageapi.Settings](t, m, "settings.get", `{}`)
	values := map[string]pageapi.SettingData{}
	for _, v := range all.Items {
		values[v.Key] = v.Value
	}
	fields := store.Fields()
	if len(all.Items) != len(fields) || len(values) != len(fields) || len(all.Pages) == 0 || len(all.Groups) == 0 {
		t.Fatalf("%d items and %d values for %d settings, %d pages, %d groups", len(all.Items), len(values), len(fields), len(all.Pages), len(all.Groups))
	}
	for i, f := range fields {
		got := all.Items[i].SettingField
		if len(values[f.Key]) == 0 || len(got.DefaultValue) == 0 || got.Key != f.Key || got.Title != f.Title || len(got.Options) != len(f.Enum) || len(got.Replaced) != len(f.EnumReplaced) {
			t.Errorf("%s: %+v", f.Key, got)
		}
		for j, o := range got.Options {
			if text := ""; json.Unmarshal(o.Value, &text) != nil || text != f.Enum[j] || len(f.EnumLabels) > 0 && o.Label != f.EnumLabels[j] {
				t.Errorf("%s: option %d is %+v", f.Key, j, o)
			}
		}
		// The type says what the values are.
		for _, v := range []pageapi.SettingData{values[f.Key], got.DefaultValue} {
			var value any
			if err := json.Unmarshal(v, &value); err != nil {
				t.Errorf("%s: %s: %v", f.Key, v, err)
			}
			ok := false
			switch got.Type {
			case "int":
				_, ok = value.(float64)
			case "bool":
				_, ok = value.(bool)
			case "list":
				_, ok = value.([]any)
			default:
				_, ok = value.(string)
			}
			if !ok {
				t.Errorf("%s, a %s, has the value %s", f.Key, got.Type, v)
			}
		}
		if (got.Min != nil) != (got.Type == "int") || (got.Max != nil) != (got.Type == "int") || (len(got.DependsOnValue) > 0) != (got.DependsOn != "") {
			t.Errorf("%s: %+v", f.Key, got)
		}
	}
}

// What a setting is, as a page reads it: JSON values, a bound of 0, and none where there is no bound.
func TestSettingsSchemaValues(t *testing.T) {
	d := deps()
	store, err := settingstest.New(t.Context(), t.TempDir(), bus.New(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	d.Settings = api.NewSettings(store)
	m := manager(t, d)
	for key, want := range map[string][]string{
		"plugins.background_tabs":      {`"defaultValue":3`, `"min":0,"max":5`},
		"ember.worker_models":          {`"defaultValue":["claude-opus-5-5[1m]"]`, `"dependsOn":"ember.enabled","dependsOnValue":true`},
		"plugins.registries":           {`"defaultValue":[]`},
		"dictation.sounds":             {`"defaultValue":true`},
		"projects.branch_instructions": {`"defaultValue":""`, `"dependsOn":"projects.branch_naming","dependsOnValue":"custom"`},
	} {
		raw := told(m.ReadArtifactResource(t.Context(), "settings.get", `{"keys":["`+key+`"]}`))
		for _, w := range want {
			if !strings.Contains(raw, w) {
				t.Errorf("%s: no %s in %s", key, w, raw)
			}
		}
		if strings.Contains(raw, `"min"`) != slices.Contains(want, `"min":0,"max":5`) {
			t.Errorf("%s: %s", key, raw)
		}
	}
}

// What daemon.capabilities says is the registry's.
func TestCapabilities(t *testing.T) {
	d := deps()
	d.Capabilities = func() command.Capabilities {
		return command.Capabilities{
			Commands: []command.Listed{{Command: command.Command{Name: "a.b", Title: "A", Category: "Cat"}}}, Panels: []command.CapabilityView{{}},
			Rendering: []command.Rendering{{Name: "math", What: "formulas"}}, Skills: []command.ShippedSkill{{Name: "s", Purpose: "p", Path: "/s"}},
		}
	}
	got := read[pageapi.Capabilities](t, manager(t, d), "daemon.capabilities", `{}`)
	equal(t, "commands", got.Commands, []pageapi.CapabilityCommand{{Name: "a.b", Title: "A", Category: "Cat"}})
	equal(t, "rendering", got.Rendering, []pageapi.CapabilityNote{{Name: "math", Description: "formulas"}})
	equal(t, "skills", got.Skills, []pageapi.CapabilitySkill{{Name: "s", Purpose: "p", Path: "/s"}})
}
