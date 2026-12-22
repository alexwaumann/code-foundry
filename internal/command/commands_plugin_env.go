package command

import (
	"context"
	"reflect"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// plugin.environment (docs/notes/plugins-3-events-flags-env.md): what plugins contribute to new
// Claude threads (session/setEnvironment), as applied, with the issues found; new
// shells get the env and PATH entries too (plugins-env-restart.md).

func pluginEnvCmd(r *Registry) Command {
	return Command{
		Name:      "plugin.environment",
		NoPalette: true,
		ReadOnly:  true,
		Title:     "Show Plugin Session Environment",
		Description: "Print what plugins add to new Claude threads (and, without the --add-dir directories, to new shells): " +
			"environment variables (names only: a value may be a secret), PATH entries and --add-dir directories, which " +
			"projects get them, and what was refused or lost to another plugin. One plugin's with a name.",
		Category:     "Plugin",
		NoKeybinding: true,
		// The same as the read plugin.environment.
		JSON: reflect.TypeFor[pageapi.PluginEnvironmentList](),
		Args: []ArgSpec{{Name: "name", Type: String, Positional: true, Description: "Plugin name (default: every plugin)"}},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			// One read, which the text shows and --json is.
			envs, err := readOperation[pageapi.PluginEnvironmentList](ctx, r, "plugin.environment", pageapi.PluginEnvironmentArgs{Name: a.String("name")})
			if err != nil {
				return Result{}, err
			}
			return Result{Message: formatPluginEnvs(a.String("name"), envs.Items), JSON: envs}, nil
		},
	}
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

// pluginEnvApplies closes plugin.environment's listing: who gets the contribution, and when
// (docs/notes/plugins-env-restart.md).
const pluginEnvApplies = "New threads in scope get this, and new terminal shells in scope get the env and PATH " +
	"entries too. Running threads and shells keep what they started with; a thread shows \"Plugin environment changed\" " +
	"until restarted (thread restart <id>)."
