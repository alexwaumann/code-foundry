package command

import (
	"context"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace"
)

// What a sandboxed thread's skill.setup, skill.update and skill.enable ask, as skill.install does
// (asks_plugin.go): a setup script runs as the user outside the sandbox, and what Claude Code
// loads in every session is read by the model there, and a Claude Code plugin's hooks and MCP
// servers run as the user. Turning one off, a Code Foundry plugin's own skill, and a skill with no
// update on offer ask nothing.

// skillFrom is where an installed or offered skill comes from, as a card says it.
func skillFrom(registry string, tier marketplace.Tier, by string) string {
	from := "It comes from the marketplace " + registry
	if tier != "" {
		from += " (" + string(tier) + ")"
	}
	if by != "" {
		from += ", by " + by
	}
	return from + "."
}

// skillLoads is what Claude Code does with a skill or plugin of kind, once it is there; it says
// "the new version" for an update.
func skillLoads(kind marketplace.Kind, it string) string {
	if kind == marketplace.KindPlugin {
		return " Claude Code loads " + it + " in every new session, in Code Foundry and outside it, and its hooks and MCP servers run programs as you there."
	}
	return " Claude Code loads " + it + " in every new session, in Code Foundry and outside it."
}

// skillWhat is what a card calls an installed one.
func skillWhat(in skill.Installed) string {
	if in.Kind == marketplace.KindPlugin {
		return "Claude Code plugin " + in.Name
	}
	return "skill " + in.Name
}

// installedOne is the installed plugin or skill that name and kind name, when exactly one is:
// otherwise the call says what is wrong.
func installedOne(skills SkillBackend, name string, kind marketplace.Kind) (skill.Installed, bool) {
	var found []skill.Installed
	for _, in := range filterInstalled(skills.Snapshot().Installed, name) {
		if kind == "" || in.Kind == kind {
			found = append(found, in)
		}
	}
	if len(found) != 1 || found[0].Local {
		return skill.Installed{}, false
	}
	return found[0], true
}

// setupSkillAsk is skill.setup's question: the script runs in a terminal of the thread's.
func setupSkillAsk(skills SkillBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		plan, err := skills.Setup(ctx, a.String("skill"))
		if err != nil {
			return nil, nil // the call says it
		}
		line, dir := quoteArgs(plan.Argv), realPath(plan.Dir)
		for arg, v := range map[string]string{"skill": plan.Name, "run": line, "cwd": dir} {
			if err := shown(arg, v); err != nil {
				return nil, err
			}
		}
		return &request.Ask{
			Title: "Run the setup script of the skill " + plan.Name + " outside the sandbox?", Summary: "Set up the skill " + plan.Name,
			Command: line, Note: "It runs in " + tildePath(dir) + ", in a terminal of its own, and does what the script there says then.",
			Allow: "Run setup", Deny: denyLabel,
			Call: &request.Call{Command: "skill.setup", Args: map[string]string{"skill": plan.Name}},
		}, nil
	}
}

// enableSkillAsk is skill.enable's question, for turning on a marketplace's plugin or skill that
// is off.
func enableSkillAsk(skills SkillBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(_ context.Context, _ Context, a Args) (*request.Ask, error) {
		if !a.Bool("enabled") || a.String("plugin") != "" {
			return nil, nil
		}
		in, ok := installedOne(skills, a.String("skill"), marketplaceKind(a))
		if !ok || in.Enabled {
			return nil, nil // the call says what is wrong, or does nothing
		}
		if err := shown("skill", in.Name+in.By); err != nil {
			return nil, err
		}
		return &request.Ask{
			Title: "Enable the " + skillWhat(in) + "?", Summary: "Enable the " + skillWhat(in),
			Note:  skillFrom(in.Registry, in.Tier, in.By) + skillLoads(in.Kind, "it"),
			Allow: "Enable", Deny: denyLabel,
			Call: &request.Call{Command: "skill.enable", Args: map[string]string{"skill": in.ID(), "kind": string(in.Kind), "enabled": "true"}},
		}, nil
	}
}

// updateSkillAsk is skill.update's question: for one plugin or skill, or for every one with an
// update on offer. Claude Code decides whether a plugin has one, so a plugin named asks always,
// and a skill only when its marketplace has a newer one.
func updateSkillAsk(skills SkillBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(_ context.Context, _ Context, a Args) (*request.Ask, error) {
		if a.Bool("check") {
			return nil, nil
		}
		kind := marketplaceKind(a)
		if name := a.String("skill"); name != "" {
			in, ok := installedOne(skills, name, kind)
			if !ok || in.Kind == marketplace.KindSkill && in.Update == nil {
				return nil, nil // the call says what is wrong, or does nothing
			}
			if err := shown("skill", in.Name+in.By); err != nil {
				return nil, err
			}
			note := skillFrom(in.Registry, in.Tier, in.By)
			if in.Update != nil && in.Version != "" && in.Update.Version != "" {
				note += " It goes from " + in.Version + " to " + in.Update.Version + "."
			}
			return &request.Ask{
				Title: "Update the " + skillWhat(in) + "?", Summary: "Update the " + skillWhat(in),
				Note:  note + skillLoads(in.Kind, "the new version"),
				Allow: "Update", Deny: denyLabel,
				Call: &request.Call{Command: "skill.update", Args: map[string]string{"skill": in.ID(), "kind": string(in.Kind)}},
			}, nil
		}
		ups := skills.Updates(kind)
		if len(ups) == 0 {
			return nil, nil
		}
		names, plugins := make([]string, len(ups)), false
		for i, in := range ups {
			names[i] = in.Name
			if in.Update.Version != "" {
				names[i] += " " + in.Update.Version
			}
			plugins = plugins || in.Kind == marketplace.KindPlugin
			if err := shown("skill", in.Name); err != nil {
				return nil, err
			}
		}
		loads := " Claude Code loads the new versions in every new session, in Code Foundry and outside it."
		if plugins {
			loads = " Claude Code loads the new versions in every new session, in Code Foundry and outside it, and a plugin's hooks and MCP servers run programs as you there."
		}
		args := map[string]string{}
		if kind != "" {
			args["kind"] = string(kind)
		}
		return &request.Ask{
			Title: "Update the plugins and skills that have an update?", Summary: "Update " + strings.Join(names, ", "),
			Note:  "On offer now: " + strings.Join(names, ", ") + "." + loads + " What is on offer when you allow it is what updates.",
			Allow: "Update", Deny: denyLabel,
			Call: &request.Call{Command: "skill.update", Args: args},
		}, nil
	}
}
