package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// plugin.list with a plugin prints its row, its wake sources and what it adds to new threads, of
// the one read that is its --json.
func TestPluginListOne(t *testing.T) {
	// The table of plugin.list is the service's; the wake sources are the read plugin.list.
	b := &commandtest.Plugin{Plugins: []*v1.Plugin{
		{Name: "gh", DisplayName: "GitHub", Version: "0.1.0", State: v1.PluginState_PLUGIN_STATE_RUNNING, Enabled: true,
			Wakes: []*v1.PluginWake{{Name: "checks-done", Title: "Checks done", Description: "Every check on the head completed.",
				SubscribeLine: "code-foundry thread subscribe --plugin gh/checks-done",
				Args: []*v1.PluginWakeArg{
					{Name: "pr", Type: "string", Required: true, Context: "pr", Description: "owner/name#123"},
					{Name: "conclusion", Type: "enum", EnumValues: []string{"success", "failure"}},
				}}}},
		{Name: "hello", Version: "0.1.0", State: v1.PluginState_PLUGIN_STATE_DISABLED,
			Wakes: []*v1.PluginWake{{Name: "tick", Title: "Tick", SubscribeLine: "code-foundry thread subscribe --plugin hello/tick",
				Args: []*v1.PluginWakeArg{{Name: "every", Type: "duration", DefaultValue: "10s", Description: "How often"}}}}},
		{Name: "quiet", Version: "1.0.0", State: v1.PluginState_PLUGIN_STATE_RUNNING, Enabled: true},
	}}
	reg := newRegistry()
	all := []pageapi.PluginDetails{
		{Name: "gh", DisplayName: "GitHub", Version: "0.1.0", State: "running", Enabled: true,
			Wakes: []pageapi.PluginWake{{Name: "checks-done", Title: "Checks done", Description: "Every check on the head completed.",
				SubscribeLine: "code-foundry thread subscribe --plugin gh/checks-done",
				Args: []pageapi.PluginWakeArg{
					{Name: "pr", Type: "string", Required: true, Context: "pr", Description: "owner/name#123"},
					{Name: "conclusion", Type: "enum", EnumValues: []string{"success", "failure"}},
				}}}},
		{Name: "hello", Version: "0.1.0", State: "disabled",
			Wakes: []pageapi.PluginWake{{Name: "tick", Title: "Tick", SubscribeLine: "code-foundry thread subscribe --plugin hello/tick",
				Args: []pageapi.PluginWakeArg{{Name: "every", Type: "duration", DefaultValue: "10s", Description: "How often"}}}}},
		{Name: "quiet", Version: "1.0.0", State: "running", Enabled: true, Environment: &pageapi.PluginEnvironment{
			Plugin: "quiet", Variables: []string{"TOKEN"}, PathPrepend: []string{"/opt/quiet/bin"}}},
	}
	commandtest.WithData(reg).AnswerFunc("plugin.list", func(raw json.RawMessage) (any, error) {
		var a pageapi.PluginListArgs
		_ = json.Unmarshal(raw, &a)
		for _, p := range all {
			if p.Name == a.Plugin {
				return pageapi.Plugins{Items: []pageapi.PluginDetails{p}}, nil
			}
		}
		if a.Plugin != "" {
			return nil, command.InvalidArg("plugin", "no plugin %q", a.Plugin)
		}
		return pageapi.Plugins{Items: all}, nil
	})
	if err := command.RegisterPlugin(reg, b); err != nil {
		t.Fatal(err)
	}
	invoke := func(args map[string]string) (command.Result, error) {
		return reg.Invoke(context.Background(), command.Context{}, "plugin.list", args)
	}
	res, err := invoke(map[string]string{"plugin": "gh"})
	if err != nil {
		t.Fatal(err)
	}
	want := "wake sources:\n" +
		"gh/checks-done — Checks done\n" +
		"  Every check on the head completed.\n" +
		"  --arg pr=… (string, required, default this thread's pull request): owner/name#123\n" +
		"  --arg conclusion=… (enum success|failure)\n" +
		"  code-foundry thread subscribe --plugin gh/checks-done\n\n" +
		"plugin gh adds nothing to new threads"
	if !strings.HasPrefix(res.Message, "NAME") || strings.Contains(res.Message, "hello") || !strings.HasSuffix(res.Message, want) {
		t.Errorf("gh =\n%s\nwant it to end in\n%s", res.Message, want)
	}
	js, err := res.EncodeJSON()
	if err != nil {
		t.Fatal(err)
	}
	var list pageapi.Plugins
	if err := json.Unmarshal([]byte(js), &list); err != nil || len(list.Items) != 1 || list.Items[0].Wakes[0].Args[0].Context != "pr" {
		t.Errorf("json = %s (%v)", js, err)
	}

	if res, err := invoke(map[string]string{"plugin": "hello"}); err != nil || !strings.Contains(res.Message, "hello/tick — Tick [plugin disabled: enable it to subscribe]") {
		t.Errorf("hello = %q, %v", res.Message, err)
	}
	res, err = invoke(map[string]string{"plugin": "quiet"})
	if err != nil || !strings.Contains(res.Message, "wake sources:\n  none") || !strings.Contains(res.Message, "  env TOKEN\n  PATH += /opt/quiet/bin") {
		t.Errorf("quiet = %q, %v", res.Message, err)
	}
	if _, err := invoke(map[string]string{"plugin": "nope"}); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("nope = %v", err)
	}
	list2, err := invoke(nil)
	if err != nil || !strings.Contains(list2.Message, " checks-done ") || !strings.Contains(list2.Message, " tick ") || strings.Contains(list2.Message, "wake sources:") {
		t.Errorf("plugin list =\n%s\n%v", list2.Message, err)
	}
}
