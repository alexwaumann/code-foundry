package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// skillWork is how long a page waits for a change in the marketplace: a `claude plugin` call, then
// the re-read's two (its marketplaces and its plugins), each held to skill.DefaultClaudeTimeout.
// A page that leaves first stops the call as Ctrl-C would; a skill's copy is staged and renamed.
const skillWork = 3*skill.DefaultClaudeTimeout + time.Minute

// skill.*: the Skills marketplace. List says what is installed, or what a checkout's .claude
// folder offers; search searches the marketplaces Claude Code has; install, enable, update and
// uninstall act on a marketplace plugin (through `claude plugin`) or a standalone skill (a
// directory in ~/.claude/skills); enable --plugin turns one of a Code Foundry plugin's skills on
// or off; setup runs a skill's setup script in a terminal tab. The plugin.* commands (Code
// Foundry's own plugins) are another thing.

// SkillBackend is the skill store (*skill.Store) as the skill.* commands use it.
type SkillBackend interface {
	Snapshot() *skill.Snapshot
	// EnsureLoaded reads once when nothing has been read yet, as every operation does first.
	EnsureLoaded(ctx context.Context)
	Refresh(ctx context.Context) error
	EntryRef(name string, kind marketplace.Kind) (marketplace.Entry, error)
	Install(ctx context.Context, name string, kind marketplace.Kind) (skill.Change, error)
	Enable(ctx context.Context, name string, kind marketplace.Kind) (skill.Change, error)
	Disable(ctx context.Context, name string, kind marketplace.Kind) (skill.Change, error)
	Update(ctx context.Context, name string, kind marketplace.Kind) ([]skill.Change, error)
	// UpdateAsked is Update held to the offers the user was asked about, by ID (skill.Store.UpdateAsked).
	UpdateAsked(ctx context.Context, name string, kind marketplace.Kind, asked map[string]string) ([]skill.Change, error)
	Updates(kind marketplace.Kind) []skill.Installed
	Uninstall(ctx context.Context, name string, kind marketplace.Kind) (skill.Change, error)
	Setup(ctx context.Context, name string) (skill.SetupPlan, error)
}

var _ SkillBackend = (*skill.Store)(nil)

// SkillDeps are the skill.* commands' dependencies. skill.setup starts its terminal
// through Terminal (as terminal.new does), owned by the context's thread (Thread) or
// worktree (Project). Plugins turns a Code Foundry plugin's skills on and off (skill.enable
// --plugin); without it that is refused.
type SkillDeps struct {
	Skills   SkillBackend
	Terminal TerminalBackend
	Project  ProjectLister
	Thread   ThreadBackend
	Plugins  PluginSkills
}

// PluginSkills is the switch of a Code Foundry plugin's skills (PluginBackend.SetSkill).
type PluginSkills interface {
	SetSkill(ctx context.Context, name, skillName string, enabled bool) (*v1.Plugin, error)
}

// RestartWarning is what disabling or uninstalling a plugin or skill means for threads.
const RestartWarning = "Threads that are running keep it until they restart. New threads pick this up at once."

// NoSkillOwner is how skill.setup refuses a context with no thread or project.
const NoSkillOwner = "select a thread or project first"

// RegisterSkill registers skill.list, skill.search, skill.install, skill.enable, skill.update,
// skill.uninstall and skill.setup.
func RegisterSkill(r *Registry, d SkillDeps) error {
	if d.Skills == nil {
		d.Skills = noSkills{}
	}
	nameArg := ArgSpec{Name: "skill", Type: String, Required: true, Positional: true,
		Description: "The plugin or skill's name (skill.search lists them); <name>@<marketplace> names a plugin"}
	kindArg := ArgSpec{Name: "kind", Type: Enum, Enum: []string{string(marketplace.KindPlugin), string(marketplace.KindSkill)},
		Description: "plugin or skill, when a plugin and a skill share the name"}
	kindOf := marketplaceKind
	return r.RegisterAll(
		skillListCommand(r),
		Command{
			Name:      "skill.search",
			JSON:      reflect.TypeFor[pageapi.SkillSearchResult](),
			NoPalette: true,
			Title:     "Search Skills",
			Description: "Search the plugins and skills of the marketplaces Claude Code has (claude plugin marketplace list): " +
				"name, description, keywords and author, name matches first; no query lists them by name. " +
				"Shows what is installed and each marketplace's state. --fresh updates every marketplace first " +
				"(claude plugin marketplace update; network), which the app also does every hour.",
			Category:     "Skill",
			NoKeybinding: true,
			// The row keeps the title and the place in the palette of the refresh it took over.
			Rows: []Row{{Args: map[string]string{"fresh": "true"}, Title: "Refresh Skill Marketplaces"}},
			Args: []ArgSpec{
				{Name: "query", Type: String, Positional: true, Description: "Words that must all match (case-insensitive)"},
				{Name: "tier", Type: Enum, Enum: []string{string(marketplace.TierEnterprise), string(marketplace.TierCommunity)}, Description: "Only this tier"},
				{Name: "kind", Type: Enum, Enum: []string{string(marketplace.KindPlugin), string(marketplace.KindSkill)}, Description: "Only plugins or only skills"},
				{Name: "limit", Type: Int, Default: "50", Description: "At most this many (up to 500)"},
				{Name: "after", Type: String, Description: "Go on after a page of the same search: its next"},
				{Name: "fresh", Type: Bool, Description: "Update the marketplaces first (claude plugin marketplace update; network)"},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				var refreshErr error
				if a.Bool("fresh") {
					refreshErr = d.Skills.Refresh(ctx)
					if refreshErr != nil && len(d.Skills.Snapshot().Registries) == 0 {
						return Result{}, Failed(refreshErr)
					}
				}
				var warnings []string
				if refreshErr != nil {
					warnings = append(warnings, "the marketplaces were not updated: "+refreshErr.Error())
				}
				// Fetched above already, so that its failure is the command's.
				found, err := readOnce[pageapi.SkillSearchResult](ctx, r, uctx, "skill.search", a, map[string]any{"fresh": nil})
				if err != nil {
					return Result{}, err
				}
				return Result{Message: formatSkillSearch(found, d.Skills.Snapshot(), refreshErr), JSON: found, Warnings: warnings}, nil
			},
		},
		Command{
			Name:      "skill.install",
			Page:      &PageAction{Changes: []string{"skill.list", "skill.search"}, Takes: skillWork},
			JSON:      skillChangeJSON,
			NoPalette: true,
			Title:     "Install Skill",
			Description: "Install a marketplace plugin (claude plugin install <name>@<marketplace>) or copy a skill into " +
				"~/.claude/skills/<name>. A skill whose name is taken by a directory Code Foundry did not install is refused. " +
				"New threads pick it up at once.",
			Category: "Skill",
			Args:     []ArgSpec{nameArg, kindArg, askedEntryArg},
			Asks:     installSkillAsk(d.Skills),
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if asked := a.String(askedEntryArg.Name); asked != "" {
					d.Skills.EnsureLoaded(ctx)
					e, err := d.Skills.EntryRef(a.String("skill"), kindOf(a))
					if err != nil {
						return Result{}, skillErr(err)
					}
					if entryDigest(e) != asked {
						return Result{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("%s in the marketplaces is not what the user was asked about any more; nothing was installed", a.String("skill")))
					}
				}
				ch, err := d.Skills.Install(ctx, a.String("skill"), kindOf(a))
				if err != nil {
					return Result{}, skillErr(err)
				}
				return Result{Message: changeLine(ch), JSON: skillChange(ch)}, nil
			},
		},
		skillEnableCommand(d, nameArg, kindArg),
		Command{
			Name:  "skill.update",
			Page:  &PageAction{Changes: []string{"skill.list", "skill.search"}, Takes: skillWork},
			JSON:  reflect.TypeFor[pageapi.SkillChangeList](),
			Title: "Update Skills",
			Description: "Update a plugin (claude plugin update) or a skill (copied again from its marketplace when that has a newer " +
				"commit; a disabled skill updates where it is), or every plugin and skill with an update; --check only lists them. " +
				"A skill's setup counts as done only while its setup script is unchanged.",
			Category: "Skill",
			Args: []ArgSpec{
				{Name: "skill", Type: String, Positional: true, Description: "The plugin or skill (default: every one with an update)"},
				kindArg,
				{Name: "check", Type: Bool, Description: "List the updates and install none"},
				askedOffersArg,
			},
			Asks: updateSkillAsk(d.Skills),
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if a.Bool("check") {
					ups := d.Skills.Updates(kindOf(a))
					if name := a.String("skill"); name != "" {
						ups = filterInstalled(ups, name)
					}
					offers := make([]pageapi.SkillChange, 0, len(ups))
					for _, u := range ups {
						c := pageapi.SkillChange{Op: "update", Kind: pageapi.SkillKind(u.Kind), Name: u.Name, Registry: u.Registry, PreviousVersion: u.Version}
						if u.Update != nil {
							c.Version = u.Update.Version
						}
						offers = append(offers, c)
					}
					return Result{Message: formatSkillUpdates(installedViews(ups)), JSON: pageapi.SkillChangeList{Items: offers}}, nil
				}
				held, err := heldOffers(ctx, a)
				if err != nil {
					return Result{}, err
				}
				var chs []skill.Change
				if held != nil {
					chs, err = d.Skills.UpdateAsked(ctx, a.String("skill"), kindOf(a), held)
				} else {
					chs, err = d.Skills.Update(ctx, a.String("skill"), kindOf(a))
				}
				if err != nil {
					return Result{}, skillErr(err)
				}
				if len(chs) == 0 {
					return Result{Message: "every plugin and skill is up to date", JSON: pageapi.SkillChangeList{Items: []pageapi.SkillChange{}}}, nil
				}
				lines := make([]string, len(chs))
				for i, ch := range chs {
					lines[i] = changeLine(ch)
				}
				out := make([]pageapi.SkillChange, len(chs))
				for i, ch := range chs {
					out[i] = skillChange(ch)
				}
				return Result{Message: strings.Join(lines, "\n"), JSON: pageapi.SkillChangeList{Items: out}}, nil
			},
		},
		Command{
			Name:      "skill.uninstall",
			Page:      &PageAction{Changes: []string{"skill.list", "skill.search"}, Takes: skillWork},
			JSON:      skillChangeJSON,
			NoPalette: true,
			Title:     "Uninstall Skill",
			Description: "Uninstall a marketplace plugin (claude plugin uninstall) or delete a skill Code Foundry installed (from " +
				"~/.claude/skills or the disabled skills) and its record. A local skill, one that Code Foundry did not install, is " +
				"the user's own folder, which it leaves alone. " + RestartWarning,
			Category:      "Skill",
			Args:          []ArgSpec{nameArg, kindArg},
			Confirm:       "Uninstall {skill}?",
			ConfirmDetail: uninstallGoes(nil) + " You can install it again later.",
			DynamicConfirm: func(_ context.Context, _ Context, a Args) (string, string) {
				return skillUninstallConfirm(d.Skills.Snapshot(), a.String("skill"), kindOf(a))
			},
			ConfirmLabel: "Uninstall",
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				ch, err := d.Skills.Uninstall(ctx, a.String("skill"), kindOf(a))
				if err != nil {
					return Result{}, skillErr(err)
				}
				return Result{Message: changeLine(ch), JSON: skillChange(ch)}, nil
			},
		},
		Command{
			Name:      "skill.setup",
			Page:      &PageAction{Changes: []string{"layout.get", "skill.list", "skill.search", "terminal.list"}, NewTab: true},
			JSON:      terminalJSON,
			NoPalette: true,
			Title:     "Run Skill Setup",
			Description: "Run a skill's setup script (/bin/sh <script> in the skill's directory) in a terminal tab " +
				"of the active thread or worktree; when it exits 0 the skill no longer needs setup.",
			Category: "Skill",
			Args:     []ArgSpec{{Name: "skill", Type: String, Required: true, Positional: true, Description: "The skill's name"}, askedSetupArg},
			Asks:     setupSkillAsk(d.Skills),
			CallDetail: func(ctx context.Context, _ Context, a Args) (string, error) {
				plan, err := d.Skills.Setup(ctx, a.String("skill"))
				if err != nil {
					return "", skillErr(err)
				}
				return "It runs " + strconv.Quote(strings.Join(plan.Argv, " ")) + " in " + strconv.Quote(plan.Dir), nil
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				o, err := setupOwner(ctx, d, c)
				if err != nil {
					return Result{}, err
				}
				plan, err := d.Skills.Setup(ctx, a.String("skill"))
				if err != nil {
					return Result{}, skillErr(err)
				}
				if asked := a.String(askedSetupArg.Name); asked != "" && asked != setupDigest(plan) {
					return Result{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("the setup of the skill %s is not what the user was asked about any more; nothing ran", plan.Name))
				}
				t, err := d.Terminal.Create(ctx, CreateTerminalParams{
					Argv: plan.Argv, Cwd: plan.Dir, Labels: termlabel.SetupTerminal(o.thread, o.project, o.worktree, plan.Name),
				})
				if err != nil {
					return Result{}, err
				}
				return terminalResult(ctx, r, fmt.Sprintf("running %s's setup (%s) in terminal %s", plan.Name, plan.Script, t.GetId()), t.GetId())
			},
		},
	)
}

// setupOwner is who owns a setup terminal: the context's thread, else its worktree,
// else its project's main worktree. None is ErrInvalidArgs (NoSkillOwner).
func setupOwner(ctx context.Context, d SkillDeps, c Context) (owner, error) {
	switch {
	case c.ActiveThreadID != "" || c.ActiveWorktreePath != "":
		return shellOwner(ctx, d.Project, d.Thread, c, "", "", NoSkillOwner)
	case c.ActiveProjectID != "":
		res, err := d.Project.List(ctx)
		if err != nil {
			return owner{}, err
		}
		for _, p := range res {
			if p.GetId() == c.ActiveProjectID {
				return owner{project: p.GetId(), worktree: p.GetPath(), cwd: p.GetPath()}, nil
			}
		}
		return owner{}, InvalidArg("context-project", "no project %s", c.ActiveProjectID)
	}
	return owner{}, InvalidArg("context-thread", "%s", NoSkillOwner)
}

// skillErr maps the store's refusals (not found, ambiguous, a name taken, a local skill,
// no setup script) to ErrInvalidArgs, an update the user was not asked about to
// FailedPrecondition (changed, when its offer moved on since), and everything else (claude
// failing, the disk) to the command's own failure.
func skillErr(err error) error {
	switch {
	case errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded):
		return err
	case errors.Is(err, skill.ErrNotAsked):
		return refuse.Connect(connect.CodeFailedPrecondition, err)
	}
	for _, refusal := range []error{skill.ErrNotFound, skill.ErrAmbiguous, skill.ErrCollision, skill.ErrLocal, skill.ErrNoSetup, skill.ErrInvalidName} {
		if errors.Is(err, refusal) {
			return InvalidArg("skill", "%s", err)
		}
	}
	return Failed(err)
}

// changeLine is one Change for the CLI.
func changeLine(ch skill.Change) string {
	what := string(ch.Kind) + " " + ch.Name
	if ch.Kind == marketplace.KindPlugin && ch.Registry != "" {
		what = string(ch.Kind) + " " + skill.PluginID(ch.Name, ch.Registry)
	}
	version := ""
	if ch.Version != "" {
		version = " " + ch.Version
	}
	var line string
	switch {
	case ch.Error != "":
		return fmt.Sprintf("%s: update failed: %s", what, ch.Error)
	case ch.Unchanged && ch.Op == skill.OpInstall:
		line = what + version + " is installed already"
	case ch.Unchanged && ch.Op == skill.OpUpdate:
		line = what + version + " is up to date"
	case ch.Unchanged:
		line = what + " is " + pastOp(ch.Op) + " already"
	case ch.Op == skill.OpUpdate:
		line = fmt.Sprintf("updated %s %s → %s", what, cmp.Or(ch.PreviousVersion, "?"), cmp.Or(ch.Version, "?"))
	case ch.Op == skill.OpInstall:
		line = "installed " + what + version
		if ch.Registry != "" {
			line += " from " + ch.Registry
		}
	default:
		line = pastOp(ch.Op) + " " + what
	}
	if ch.Kind == marketplace.KindSkill && ch.Dir != "" && !ch.Unchanged && ch.Op != skill.OpUninstall {
		line += " (" + ch.Dir + ")"
	}
	if ch.NeedsSetup {
		line += "\nit has a setup script (" + ch.SetupScript + "); run it in a terminal with: code-foundry skill setup " + ch.Name
	}
	return line
}

// pastOp is "enabled", "disabled", "uninstalled".
func pastOp(op skill.Op) string {
	if strings.HasSuffix(string(op), "e") {
		return string(op) + "d"
	}
	return string(op) + "ed"
}

// skillChangeJSON is the --json of the skill verbs that change one.
var skillChangeJSON = reflect.TypeFor[pageapi.SkillChange]()

// skillChange is ch as the contract has it.
func skillChange(ch skill.Change) pageapi.SkillChange {
	return pageapi.SkillChange{
		Op: pageapi.SkillOp(ch.Op), Kind: pageapi.SkillKind(ch.Kind), Name: ch.Name, Registry: ch.Registry, Message: ch.Message,
		Version: ch.Version, PreviousVersion: ch.PreviousVersion, Unchanged: ch.Unchanged, Dir: ch.Dir,
		NeedsSetup: ch.NeedsSetup, SetupScript: ch.SetupScript, Error: ch.Error,
	}
}

// SkillInstalledView is a skill.Installed for skill.update --check.
type SkillInstalledView struct {
	Kind     marketplace.Kind `json:"kind"`
	Name     string           `json:"name"`
	Registry string           `json:"registry,omitempty"`
	Version  string           `json:"version,omitempty"`
	Update   string           `json:"update,omitempty"`
	Enabled  bool             `json:"enabled"`
}

// noMarketplace is skill.search's answer when Claude Code has no marketplace.
const noMarketplace = "Claude Code has no plugin marketplace; add your organization's with: claude plugin marketplace add <owner>/<repo> " +
	"(for example the " + skill.ExpectedMarketplace + " repository)"

func formatSkillSearch(found pageapi.SkillSearchResult, snap *skill.Snapshot, refreshErr error) string {
	var sb strings.Builder
	if len(snap.Registries) == 0 {
		sb.WriteString(noMarketplace)
		if snap.Err != "" {
			sb.WriteString("\nerror: " + snap.Err)
		}
		return sb.String()
	}
	if len(found.Items) == 0 {
		sb.WriteString("nothing matches\n")
	} else {
		tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "NAME\tKIND\tTIER\tVERSION\tINSTALLED\tBY\tDESCRIPTION")
		for _, e := range found.Items {
			inst, tier := string(e.State), string(e.Tier)
			if e.State == "not-installed" {
				inst = "-"
			}
			if e.UpdateVersion != "" {
				inst += " (update)"
			}
			if e.Tier == "public" {
				tier = "-"
			}
			kind := string(e.Kind)
			if len(e.Skills) > 0 {
				kind += " (" + plural(len(e.Skills), "skill") + ")"
			}
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\n", e.Name, kind, tier, cmp.Or(e.Version, "-"),
				inst, cmp.Or(e.By, "-"), truncateRunes(e.Description, 60))
		}
		_ = tw.Flush()
		lines := strings.Split(sb.String(), "\n")
		for i, l := range lines {
			lines[i] = strings.TrimRight(l, " ")
		}
		sb.Reset()
		sb.WriteString(strings.Join(lines, "\n"))
		if found.More {
			fmt.Fprintf(&sb, "%d of %d shown (more: --after %s)\n", len(found.Items), found.Total, found.Next)
		}
	}
	if refreshErr != nil {
		sb.WriteString("refresh failed: " + refreshErr.Error() + "\n")
	}
	sb.WriteString(formatRegistries(snap))
	return strings.TrimRight(sb.String(), "\n")
}

func formatRegistries(snap *skill.Snapshot) string {
	if len(snap.Registries) == 0 {
		return noMarketplace
	}
	var sb strings.Builder
	for _, r := range snap.Registries {
		fmt.Fprintf(&sb, "marketplace %s", r.Name)
		if r.Repo != "" {
			fmt.Fprintf(&sb, " (%s)", r.Repo)
		}
		fmt.Fprintf(&sb, ": %d plugin(s), %d skill(s)", r.Plugins, r.Skills)
		if !r.ReadAt.IsZero() {
			sb.WriteString(", read " + r.ReadAt.Local().Format("2006-01-02 15:04"))
		}
		sb.WriteString("\n")
		if r.Err != "" {
			sb.WriteString("  error: " + r.Err + "\n")
		}
		for _, is := range r.Issues {
			sb.WriteString("  issue: " + is + "\n")
		}
	}
	if snap.Err != "" {
		sb.WriteString("error: " + snap.Err + "\n")
	}
	return strings.TrimRight(sb.String(), "\n")
}

func filterInstalled(l []skill.Installed, name string) []skill.Installed {
	var out []skill.Installed
	for _, in := range l {
		if in.Name == name || in.ID() == name {
			out = append(out, in)
		}
	}
	return out
}

func installedViews(l []skill.Installed) []SkillInstalledView {
	out := []SkillInstalledView{}
	for _, in := range l {
		v := SkillInstalledView{Kind: in.Kind, Name: in.Name, Registry: in.Registry, Version: in.Version, Enabled: in.Enabled}
		if in.Update != nil {
			v.Update = in.Update.Version
		}
		out = append(out, v)
	}
	return out
}

func formatSkillUpdates(l []SkillInstalledView) string {
	if len(l) == 0 {
		return "every plugin and skill is up to date"
	}
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "NAME\tKIND\tINSTALLED\tAVAILABLE\tMARKETPLACE")
	for _, v := range l {
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", v.Name, v.Kind, cmp.Or(v.Version, "-"), v.Update, v.Registry)
	}
	_ = tw.Flush()
	sb.WriteString("install with: code-foundry skill update [<name>]")
	return sb.String()
}

// noSkills stands in for a missing skill store: every command fails Unimplemented.
type noSkills struct{}

var errNoSkills = connect.NewError(connect.CodeUnimplemented, errors.New("the skill store is not running"))

func (noSkills) Snapshot() *skill.Snapshot                  { return &skill.Snapshot{} }
func (noSkills) EnsureLoaded(context.Context)               {}
func (noSkills) Refresh(context.Context) error              { return errNoSkills }
func (noSkills) Updates(marketplace.Kind) []skill.Installed { return nil }
func (noSkills) Setup(context.Context, string) (skill.SetupPlan, error) {
	return skill.SetupPlan{}, errNoSkills
}
func (noSkills) EntryRef(string, marketplace.Kind) (marketplace.Entry, error) {
	return marketplace.Entry{}, errNoSkills
}

func (noSkills) Install(context.Context, string, marketplace.Kind) (skill.Change, error) {
	return skill.Change{}, errNoSkills
}
func (noSkills) Enable(context.Context, string, marketplace.Kind) (skill.Change, error) {
	return skill.Change{}, errNoSkills
}
func (noSkills) Disable(context.Context, string, marketplace.Kind) (skill.Change, error) {
	return skill.Change{}, errNoSkills
}
func (noSkills) Update(context.Context, string, marketplace.Kind) ([]skill.Change, error) {
	return nil, errNoSkills
}
func (noSkills) UpdateAsked(context.Context, string, marketplace.Kind, map[string]string) ([]skill.Change, error) {
	return nil, errNoSkills
}
func (noSkills) Uninstall(context.Context, string, marketplace.Kind) (skill.Change, error) {
	return skill.Change{}, errNoSkills
}

// skillUninstallConfirm is skill.uninstall's question, in the words of the Skills page's Uninstall
// dialog, so that a page or a thread is asked as the window asks: what goes with it, and how long a
// running thread keeps it. ref is the call's name (<name>@<marketplace> for a plugin).
func skillUninstallConfirm(snap *skill.Snapshot, ref string, kind marketplace.Kind) (question, detail string) {
	name, registry, _ := strings.Cut(ref, "@")
	var in *skill.Installed
	if snap != nil {
		for i := range snap.Installed {
			e := &snap.Installed[i]
			if e.Name == name && (kind == "" || e.Kind == kind) && (registry == "" || e.Registry == registry) {
				in = e
				break
			}
		}
	}
	return "Uninstall " + name + "?", uninstallGoes(in) + " You can install it again later."
}

// uninstallGoes is what goes with an uninstall, and how long a running thread keeps it; in is nil
// when it is not known what is uninstalled.
func uninstallGoes(in *skill.Installed) string {
	const keeps = "Threads that are running keep it until they restart."
	switch {
	case in == nil:
		return keeps
	case in.Kind != marketplace.KindPlugin:
		return "Its folder is deleted. " + keeps
	case len(in.Skills) == 0:
		return keeps
	case len(in.Skills) == 1:
		return "Its skill goes with it. " + keeps
	}
	return fmt.Sprintf("Its %d skills go with it. Threads that are running keep them until they restart.", len(in.Skills))
}
