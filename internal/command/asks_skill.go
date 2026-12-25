package command

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace"
)

// What a sandboxed thread's skill.setup, skill.update and skill.enable ask, as skill.install does
// (asks_plugin.go): a setup script runs as the user outside the sandbox, and what Claude Code
// loads in every session is read by the model there, and a Claude Code plugin's hooks and MCP
// servers run as the user. Turning one off, a Code Foundry plugin's own skill, and a skill with no
// update on offer ask nothing. Each reads the store as its operation does (EnsureLoaded first),
// and one that finds none or several refuses the call, as the operation would.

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

// installedOne is the installed plugin or skill that name and kind name. None, several, or a
// local skill (which only removing is for) refuse the call.
func installedOne(ctx context.Context, skills SkillBackend, name string, kind marketplace.Kind) (skill.Installed, error) {
	skills.EnsureLoaded(ctx)
	var found []skill.Installed
	for _, in := range filterInstalled(skills.Snapshot().Installed, name) {
		if kind == "" || in.Kind == kind {
			found = append(found, in)
		}
	}
	switch {
	case len(found) == 0:
		return skill.Installed{}, InvalidArg("skill", "no installed %s named %q", cmp.Or(string(kind), "plugin or skill"), name)
	case len(found) > 1:
		ids := make([]string, len(found))
		for i, in := range found {
			ids[i] = string(in.Kind) + " " + in.ID()
		}
		return skill.Installed{}, InvalidArg("skill", "%q names more than one: %s; name one (--kind, or <name>@<marketplace>)", name, strings.Join(ids, ", "))
	case found[0].Local:
		return skill.Installed{}, InvalidArg("skill", "%s is a local skill, which Code Foundry did not install: only removing it is for it", name)
	}
	return found[0], nil
}

// askedEntryArg holds skill.install to the marketplace entry its question showed (entryDigest):
// another one by that name by then refuses the call, and nothing is installed.
var askedEntryArg = ArgSpec{Name: "asked-entry", Type: String, Internal: ForQuestion,
	Description: "The entry the user was asked about: another one by that name by then refuses the call"}

// entryDigest is what an install's question shows of marketplace entry e: where it comes from,
// and which commit of it.
func entryDigest(e marketplace.Entry) string {
	return ConfirmDigest(strings.Join([]string{string(e.Kind), e.Registry, e.Name, e.Path, e.Version, e.CommitSHA, e.By}, "\x00"))
}

// askedSetupArg holds skill.setup to the setup its question showed (setupDigest): one that
// changed refuses the call, and nothing runs.
var askedSetupArg = ArgSpec{Name: "asked-setup", Type: String, Internal: ForQuestion,
	Description: "The setup the user was asked about: one that changed since refuses the call"}

// setupDigest is what a setup's question shows of it: where it runs, the command, and the
// script's content as it is now.
func setupDigest(plan skill.SetupPlan) string {
	script, _ := os.ReadFile(filepath.Join(plan.Dir, filepath.FromSlash(plan.Script))) // one that is gone digests as empty
	sum := sha256.Sum256(script)
	return ConfirmDigest(plan.Dir + "\x00" + quoteArgs(plan.Argv) + "\x00" + hex.EncodeToString(sum[:]))
}

// setupSkillAsk is skill.setup's question: the script runs in a terminal of the thread's.
func setupSkillAsk(skills SkillBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		plan, err := skills.Setup(ctx, a.String("skill"))
		if err != nil {
			return nil, unworkable("the skill's setup", skillErr(err))
		}
		line, dir := quoteArgs(plan.Argv), realPath(plan.Dir)
		for arg, v := range map[string]string{"skill": plan.Name, "run": line, "cwd": dir} {
			if err := shown(arg, v); err != nil {
				return nil, err
			}
		}
		return &request.Ask{
			Title: "Run the setup script of the skill " + plan.Name + " outside the sandbox?", Summary: "Set up the skill " + plan.Name,
			Command: line, Note: "It runs in " + tildePath(dir) + ", in a terminal of its own. A script that changes before you allow it does not run.",
			Allow: "Run setup", Deny: denyLabel,
			Call: &request.Call{Command: "skill.setup", Args: map[string]string{"skill": plan.Name, askedSetupArg.Name: setupDigest(plan)}},
		}, nil
	}
}

// enableSkillAsk is skill.enable's question, for turning on a marketplace's plugin or skill that
// is off.
func enableSkillAsk(skills SkillBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		if !a.Bool("enabled") || a.String("plugin") != "" {
			return nil, nil
		}
		in, err := installedOne(ctx, skills, a.String("skill"), marketplaceKind(a))
		if err != nil {
			return nil, err
		}
		if in.Enabled {
			return nil, nil // it does nothing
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
// and a skill only when its marketplace has a newer one. The call is held to the offers it named,
// or to none when it found none (heldOffers).
func updateSkillAsk(skills SkillBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		if a.Bool("check") {
			return nil, nil
		}
		kind := marketplaceKind(a)
		if name := a.String("skill"); name != "" {
			in, err := installedOne(ctx, skills, name, kind)
			if err != nil {
				return nil, err
			}
			if in.Kind == marketplace.KindSkill && in.Update == nil {
				return nil, nil // it does nothing
			}
			if err := shown("skill", in.Name+in.By); err != nil {
				return nil, err
			}
			note := skillFrom(in.Registry, in.Tier, in.By)
			if in.Update != nil && in.Version != "" && in.Update.Version != "" {
				note += " It goes from " + in.Version + " to " + in.Update.Version + "."
			}
			args := map[string]string{"skill": in.ID(), "kind": string(in.Kind), askedOffersArg.Name: offersArg(map[string]string{in.ID(): in.Update.Key()})}
			return &request.Ask{
				Title: "Update the " + skillWhat(in) + "?", Summary: "Update the " + skillWhat(in),
				Note:  note + skillLoads(in.Kind, "the new version"),
				Allow: "Update", Deny: denyLabel,
				Call: &request.Call{Command: "skill.update", Args: args},
			}, nil
		}
		skills.EnsureLoaded(ctx)
		ups := skills.Updates(kind)
		if len(ups) == 0 {
			return nil, nil
		}
		names, plugins, asked := make([]string, len(ups)), false, map[string]string{}
		for i, in := range ups {
			names[i] = in.Name
			if in.Update.Version != "" {
				names[i] += " " + in.Update.Version
			}
			plugins = plugins || in.Kind == marketplace.KindPlugin
			asked[in.ID()] = in.Update.Key()
			if err := shown("skill", in.Name); err != nil {
				return nil, err
			}
		}
		loads := " Claude Code loads the new versions in every new session, in Code Foundry and outside it."
		if plugins {
			loads = " Claude Code loads the new versions in every new session, in Code Foundry and outside it, and a plugin's hooks and MCP servers run programs as you there."
		}
		args := map[string]string{askedOffersArg.Name: offersArg(asked)}
		if kind != "" {
			args["kind"] = string(kind)
		}
		return &request.Ask{
			Title: "Update the plugins and skills that have an update?", Summary: "Update " + strings.Join(names, ", "),
			Note:  "On offer: " + strings.Join(names, ", ") + "." + loads + " If another update is on offer by the time you allow it, nothing is updated.",
			Allow: "Update", Deny: denyLabel,
			Call: &request.Call{Command: "skill.update", Args: args},
		}, nil
	}
}
