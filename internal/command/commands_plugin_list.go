package command

import (
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What plugin.list <plugin> prints below the plugin's row: its wake sources, the events a
// thread subscribes to with `thread subscribe --plugin <plugin>/<source>`, with their args and
// the line that subscribes; and what it contributes to new Claude threads
// (session/setEnvironment), as applied, with the issues found; new shells get the env and PATH
// entries too.

// wakeSource is one of a plugin's wake sources, with the plugin it is of.
type wakeSource struct {
	Enabled bool
	State   pageapi.PluginState
	Target  string // <plugin>/<name>, as thread subscribe --plugin takes it
	pageapi.PluginWake
}

// pluginMore is the wake sources and the environment of p, each after a blank line.
func pluginMore(p pageapi.PluginDetails) string {
	var sources []wakeSource
	for _, w := range p.Wakes {
		sources = append(sources, wakeSource{Enabled: p.Enabled, State: p.State, Target: p.Name + "/" + w.Name, PluginWake: w})
	}
	out := "\n\nwake sources:\n"
	if len(sources) == 0 {
		out += "  none"
	} else {
		out += formatWakeSources(sources)
	}
	var envs []pageapi.PluginEnvironment
	if p.Environment != nil {
		envs = append(envs, *p.Environment)
	}
	return out + "\n\n" + formatPluginEnvs(p.Name, envs)
}

// envScopeWords says which threads get a plugin's environment.
func envScopeWords(s *pageapi.PluginEnvironmentScope) string {
	switch {
	case s == nil:
		return "every thread"
	case len(s.Projects) == 0 && !s.NoProject:
		return "no thread"
	case len(s.Projects) == 0:
		return "threads without a project"
	}
	words := "projects " + strings.Join(s.Projects, ", ")
	if s.NoProject {
		words += ", and threads without a project"
	}
	return words
}

func formatPluginEnvs(name string, envs []pageapi.PluginEnvironment) string {
	if len(envs) == 0 {
		if name != "" {
			return "plugin " + name + " adds nothing to new threads"
		}
		return "no plugin adds anything to new threads"
	}
	var blocks []string
	for _, e := range envs {
		lines := []string{"plugin " + e.Plugin}
		lines = append(lines, "  scope: "+envScopeWords(e.Scope))
		for _, name := range e.Variables {
			lines = append(lines, "  env "+name) // the read never has the value
		}
		for _, p := range e.PathPrepend {
			lines = append(lines, "  PATH += "+p)
		}
		for _, d := range e.AddDirs {
			lines = append(lines, "  --add-dir "+d)
		}
		for _, is := range e.Issues {
			lines = append(lines, "  issue: "+is)
		}
		if !e.UpdatedAt.IsZero() {
			lines = append(lines, "  pushed: "+e.UpdatedAt.Local().Format("2006-01-02 15:04:05"))
		}
		blocks = append(blocks, strings.Join(lines, "\n"))
	}
	return strings.Join(append(blocks, pluginEnvApplies), "\n\n")
}

// pluginEnvApplies closes the listing of what a plugin adds to new threads: who gets the contribution, and
// when.
const pluginEnvApplies = "New threads in scope get this, and new terminal shells in scope get the env and PATH " +
	"entries too. Running threads and shells keep what they started with; a thread shows \"Plugin environment changed\" " +
	"until restarted (thread restart <id>)."

// wakeContextWords says what a context arg defaults to.
var wakeContextWords = map[pageapi.PluginWakeContext]string{
	"thread":  "this thread's id",
	"pr":      "this thread's pull request",
	"project": "this thread's project",
}

// formatWakeSources is the text of a plugin's wake sources: per source a heading, its description, its
// args and the subscribe line.
func formatWakeSources(sources []wakeSource) string {
	var sb strings.Builder
	for i, s := range sources {
		if i > 0 {
			sb.WriteString("\n")
		}
		fmt.Fprintf(&sb, "%s — %s", s.Target, s.Title)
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
