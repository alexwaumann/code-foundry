package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// plugin.wakes (docs/notes/plugins-wake-sources.md): the plugins' wake sources, the
// events a thread subscribes to with `thread subscribe --plugin <plugin>/<source>`,
// with their args and the line that subscribes.

// WakeSourceList is plugin.wakes' --json.
type WakeSourceList struct {
	Items []WakeSource `json:"items"`
}

// WakeSource is one wake source in plugin.wakes --json: the plugin's event, as plugin.list has
// it, with the plugin it is of.
type WakeSource struct {
	Plugin      string              `json:"plugin"`
	DisplayName string              `json:"displayName"`
	Enabled     bool                `json:"enabled" doc:"Whether the plugin is on: a thread subscribes only to one that is."`
	State       pageapi.PluginState `json:"state"`
	Target      string              `json:"target" doc:"<plugin>/<name>, as thread subscribe --plugin takes it."`
	pageapi.PluginWake
}

func pluginWakesCmd(r *Registry) Command {
	return Command{
		Name:      "plugin.wakes",
		NoPalette: true,
		ReadOnly:  true,
		Title:     "List Plugin Wake Sources",
		Description: "List the plugins' wake sources: events a thread waits for with `code-foundry thread subscribe --plugin <plugin>/<source>` " +
			"instead of polling. Each with its args (which default from the subscribing thread: its id, pull request or project), " +
			"its scope and the line that subscribes.",
		Category:     "Plugin",
		NoKeybinding: true,
		JSON:         reflect.TypeFor[WakeSourceList](),
		Args:         []ArgSpec{{Name: "name", Type: String, Positional: true, Description: "Only this plugin's (default: every plugin's)"}},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			list, err := readOperation[pageapi.Plugins](ctx, r, "plugin.list", nil)
			if err != nil {
				return Result{}, err
			}
			name := strings.TrimSpace(a.String("name"))
			found := name == ""
			out := []WakeSource{}
			for _, p := range list.Plugins {
				if name != "" && p.Name != name {
					continue
				}
				found = true
				for _, w := range p.Wakes {
					out = append(out, WakeSource{Plugin: p.Name, DisplayName: p.DisplayName, Enabled: p.Enabled, State: p.State, Target: p.Name + "/" + w.Name, PluginWake: w})
				}
			}
			switch {
			case !found:
				return Result{}, InvalidArg("name", "no plugin %q (code-foundry plugin list)", name)
			case len(out) == 0 && name != "":
				return Result{Message: "plugin " + name + " declares no wake sources", JSON: WakeSourceList{Items: out}}, nil
			case len(out) == 0:
				return Result{Message: "no plugin declares wake sources", JSON: WakeSourceList{Items: out}}, nil
			}
			return Result{Message: formatWakeSources(out), JSON: WakeSourceList{Items: out}}, nil
		},
	}
}

// wakeContextWords says what a context arg defaults to.
var wakeContextWords = map[pageapi.PluginWakeContext]string{
	"thread":  "this thread's id",
	"pr":      "this thread's pull request",
	"project": "this thread's project",
}

// formatWakeSources is plugin.wakes' text: per source a heading, its description, its
// args and the subscribe line.
func formatWakeSources(sources []WakeSource) string {
	var sb strings.Builder
	for i, s := range sources {
		if i > 0 {
			sb.WriteString("\n")
		}
		fmt.Fprintf(&sb, "%s — %s (scope %s)", s.Target, s.Title, s.Scope)
		if !s.Enabled {
			fmt.Fprintf(&sb, " [plugin %s: enable it to subscribe]", s.State)
		}
		sb.WriteString("\n")
		if s.Description != "" {
			fmt.Fprintf(&sb, "  %s\n", s.Description)
		}
		for _, a := range s.Args {
			var notes []string
			typ := string(a.Type)
			if len(a.EnumValues) > 0 {
				typ += " " + strings.Join(a.EnumValues, "|")
			}
			notes = append(notes, typ)
			if a.Required {
				notes = append(notes, "required")
			}
			if w, ok := wakeContextWords[a.Context]; ok {
				notes = append(notes, "default "+w)
			} else if a.DefaultValue != "" {
				notes = append(notes, "default "+a.DefaultValue)
			}
			line := fmt.Sprintf("  --arg %s=… (%s)", a.Name, strings.Join(notes, ", "))
			if a.Description != "" {
				line += ": " + a.Description
			}
			sb.WriteString(line + "\n")
		}
		fmt.Fprintf(&sb, "  %s\n", s.SubscribeLine)
	}
	return strings.TrimRight(sb.String(), "\n")
}
