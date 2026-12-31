package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"text/tabwriter"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// marketplaceKind is --kind: plugin or skill, "" when a name names only one.
func marketplaceKind(a Args) marketplace.Kind { return marketplace.Kind(a.String("kind")) }

// skillListCommand is skill.list: what is installed, or what the .claude folders of some
// checkouts and of the user offer after a slash. Its --json is the read of its name.
func skillListCommand(r *Registry) Command {
	return Command{
		Name:      "skill.list",
		JSON:      reflect.TypeFor[pageapi.SkillListResult](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "List Skills",
		Description: "List the skills and Claude Code plugins on this Mac, with the update each has; one with its name. " +
			"With --worktree (again for more), --user or --app: the skills and commands in the .claude folders of those checkouts, " +
			"of the user and of the app, which a slash offers beside Claude Code's own and those of plugins.",
		Category:     "Skill",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "skill", Type: String, Positional: true, Description: "Only this one, by its id or name"},
			{Name: "worktree", Type: Path, Repeatable: true, Description: "A checkout whose .claude folder to list, in place of what is installed"},
			{Name: "user", Type: Bool, Description: "The user's own .claude folder, in place of what is installed"},
			inclusionArg("app", "The app's and the enabled plugins' skills, which every thread has, else left out"),
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			list, err := readOnce[pageapi.SkillListResult](ctx, r, uctx, "skill.list", a, nil)
			if err != nil {
				return Result{}, err
			}
			if a.Has("worktree") || a.Bool("user") || a.String("app") != "" {
				return Result{Message: formatFolderSkills(list.Folders), JSON: list}, nil
			}
			return Result{Message: formatInstalledSkills(list), JSON: list}, nil
		},
	}
}

func formatInstalledSkills(list pageapi.SkillListResult) string {
	var sb strings.Builder
	if len(list.Items) == 0 {
		sb.WriteString("no skills or Claude Code plugins are installed (code-foundry skill search finds some)")
	} else {
		tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "ID\tKIND\tSTATE\tVERSION\tUPDATE\tMARKETPLACE")
		for _, s := range list.Items {
			state := string(s.State)
			if s.State == "installed" && !s.Enabled {
				state = "disabled"
			}
			if s.NeedsSetup {
				state += " (needs setup)"
			}
			update := "-"
			if s.Update != nil {
				update = s.Update.Version
			}
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", s.ID, s.Kind, state, cmp.Or(s.Version, "-"), update, cmp.Or(s.Registry, "-"))
		}
		_ = tw.Flush()
	}
	if list.PluginsError != "" {
		sb.WriteString("\nClaude Code's plugins could not be listed: " + list.PluginsError)
	}
	return strings.TrimRight(sb.String(), "\n")
}

func formatFolderSkills(found []pageapi.CheckoutSkill) string {
	if len(found) == 0 {
		return "no skills or commands in those .claude folders"
	}
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "NAME\tCHECKOUT\tDESCRIPTION")
	for _, s := range found {
		where := cmp.Or(tildePath(s.Checkout), "~")
		if s.App {
			where = "(app)"
		}
		_, _ = fmt.Fprintf(tw, "/%s\t%s\t%s\n", s.Name, where, truncateRunes(s.Description, 60))
	}
	_ = tw.Flush()
	lines := strings.Split(strings.TrimRight(sb.String(), "\n"), "\n")
	for i, l := range lines {
		lines[i] = strings.TrimRight(l, " ")
	}
	return strings.Join(lines, "\n")
}

// skillEnableCommand is skill.enable: a skill or a Claude Code plugin on or off, or with
// --plugin one of a Code Foundry plugin's skills. Turning a marketplace one off asks another caller
// than the user first; a plugin's skill is switched without a question, since its plugin can give
// it back at any time.
func skillEnableCommand(d SkillDeps, nameArg, kindArg ArgSpec) Command {
	return Command{
		Name:      "skill.enable",
		Page:      &PageAction{Changes: []string{"plugin.list", "plugin.logs", "skill.list", "skill.search"}, Takes: skillWork},
		JSON:      skillChangeJSON,
		NoPalette: true,
		Title:     "Enable Skill",
		Description: "Enable an installed marketplace plugin (claude plugin enable), or move a disabled skill back into " +
			"~/.claude/skills; --enabled=false disables it (claude plugin disable), or moves a skill out of ~/.claude/skills " +
			"into Code Foundry's disabled skills. With --plugin, give one of that Code Foundry plugin's skills back to every " +
			"thread, or take it from them, running ones too, while the plugin stays on; the choice outlives updates. " + RestartWarning,
		Category: "Skill",
		Args: []ArgSpec{nameArg,
			{Name: "plugin", Type: String, Description: "The Code Foundry plugin whose skill it is (plugin.list: its skills[].name)"},
			{Name: "enabled", Type: Bool, Default: "true", Description: "On (default), or off (false)"},
			kindArg,
		},
		// The row keeps the title that turning a skill off had before 1.0.0.
		Rows:         []Row{{Args: map[string]string{"enabled": "false"}, Title: "Disable Skill", NoPalette: true}},
		Asks:         enableSkillAsk(d.Skills),
		Confirm:      "Disable {skill}? " + RestartWarning,
		ConfirmLabel: "Disable",
		// The switch is the way back: the user's own is not asked.
		ConfirmIf: othersAsked(func(_ context.Context, _ Context, a Args) bool {
			return !a.Bool("enabled") && a.String("plugin") == ""
		}),
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			name, on := a.String("skill"), a.Bool("enabled")
			if plugin := a.String("plugin"); plugin != "" {
				return pluginSkillSwitch(ctx, d.Plugins, plugin, name, on, a)
			}
			change := d.Skills.Disable
			if on {
				change = d.Skills.Enable
			}
			ch, err := change(ctx, name, marketplaceKind(a))
			if err != nil {
				return Result{}, skillErr(err)
			}
			return Result{Message: changeLine(ch), JSON: skillChange(ch)}, nil
		},
	}
}

// pluginSkillSwitch turns skill of Code Foundry plugin plugin on or off.
func pluginSkillSwitch(ctx context.Context, b PluginSkills, plugin, skill string, on bool, a Args) (Result, error) {
	if a.Has("kind") {
		return Result{}, InvalidArg("kind", "a Code Foundry plugin's skill is a skill: --kind is for one of a marketplace")
	}
	if b == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("plugins' skills cannot be switched here"))
	}
	if _, err := b.SetSkill(ctx, plugin, skill, on); err != nil {
		return Result{}, err
	}
	op, word := pageapi.SkillOp("disable"), "off"
	if on {
		op, word = "enable", "on"
	}
	return Result{
		Message: "turned " + word + " skill " + skill + " of plugin " + plugin,
		JSON:    pageapi.SkillChange{Op: op, Kind: "skill", Name: skill, Plugin: plugin},
	}, nil
}
