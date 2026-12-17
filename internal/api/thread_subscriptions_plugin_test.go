package api

import (
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func TestPluginWakesToProto(t *testing.T) {
	got := pluginWakesToProto("gh", []pluginsdk.WakeSpec{{Name: "checks-done", Title: "Checks done", Description: "All checks completed.",
		Scope: pluginsdk.WakeScopePR, Args: []pluginsdk.WakeArgSpec{
			{Name: "pr", Context: pluginsdk.WakeContextPR, Required: true},
			{Name: "conclusion", Type: pluginsdk.WakeArgEnum, Enum: []string{"success", "failure"}},
			{Name: "job", Required: true},
		}}, {Name: "tick", Title: "Tick"}})
	if len(got) != 2 {
		t.Fatalf("got %v", got)
	}
	w := got[0]
	if w.GetScope() != "pr" || w.GetSubscribeLine() != "code-foundry thread subscribe --plugin gh/checks-done --arg job=<job>" ||
		len(w.GetArgs()) != 3 || w.GetArgs()[0].GetContext() != "pr" || w.GetArgs()[0].GetType() != "string" ||
		w.GetArgs()[1].GetType() != "enum" || !slices.Equal(w.GetArgs()[1].GetEnumValues(), []string{"success", "failure"}) {
		t.Errorf("wake = %v", w)
	}
	if got[1].GetScope() != "global" || got[1].GetSubscribeLine() != "code-foundry thread subscribe --plugin gh/tick" {
		t.Errorf("tick = %v", got[1])
	}
}
