package command

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// plugin.skills.enable and plugin.skills.disable: the switch of one of a plugin's skills,
// which every thread loads while the plugin is enabled (internal/store/plugin/skills.go).

func pluginSkillCmd(r *Registry, b PluginBackend, on bool) Command {
	c := Command{
		Name:         "plugin.skills.disable",
		JSON:         pluginJSON,
		NoPalette:    true,
		Title:        "Turn Off Plugin Skill",
		Description:  "Take one of a plugin's skills from every thread, running ones too, while the plugin stays on. The choice outlives updates; uninstalling the plugin forgets it.",
		Category:     "Plugin",
		NoKeybinding: true,
	}
	if on {
		c.Name, c.Title = "plugin.skills.enable", "Turn On Plugin Skill"
		c.Description = "Give one of a plugin's skills back to every thread, running ones too, while the plugin is on. Skills are on unless turned off."
	}
	c.Args = []ArgSpec{
		{Name: "name", Type: String, Required: true, Positional: true, Description: "Plugin name (code-foundry plugin list)"},
		{Name: "skill", Type: String, Required: true, Positional: true, Description: "The skill, as plugin list --json names it (skills[].name)"},
	}
	c.Run = func(ctx context.Context, _ Context, a Args) (Result, error) {
		name, skill := a.String("name"), a.String("skill")
		if _, err := b.SetSkill(ctx, connect.NewRequest(&v1.SetPluginSkillRequest{Name: name, Skill: skill, Enabled: on})); err != nil {
			return Result{}, err
		}
		word := "off"
		if on {
			word = "on"
		}
		return pluginResult(ctx, r, "turned "+word+" skill "+skill+" of plugin "+name, name)
	}
	return c
}
