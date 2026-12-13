// Command mockgen writes what the mock daemon (gui/frontend/mock) copies from the real one
// and must never drift from: the command registry as CommandService.List answers it, and
// the settings schema as SettingsService.GetSchema answers it, plus what the registry declares
// that List does not send (commands-declared.json). `make gen` runs it; the
// output is committed like the other generated code. It ships nowhere.
//
// Both files hold the daemon's own answers, encoded as the wire's JSON: the registry is
// built by internal/command/all with no backends (a command lists the same with or
// without one) and the schema comes from a settings store over an empty file, so the
// mock reads exactly what a fresh daemon would send. What depends on state (a command's
// availability, a title that follows an update, the user's themes, a plugin's commands)
// stays the mock's to compute.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/model"
	"github.com/alexwaumann/code-foundry/internal/skills"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func main() {
	out := flag.String("out", "gui/frontend/mock/gen", "directory to write commands.json, commands-declared.json and settings-schema.json into")
	flag.Parse()
	if err := run(context.Background(), *out); err != nil {
		fmt.Fprintln(os.Stderr, "mockgen:", err)
		os.Exit(1)
	}
}

// noWindows is an Emitter nothing listens to: listing never emits.
type noWindows struct{}

func (noWindows) Emit(*v1.UiIntent) int { return 0 }
func (noWindows) Windows() int          { return 0 }

func run(ctx context.Context, out string) error {
	reg := command.NewRegistry()
	shipped, err := shippedSkills()
	if err != nil {
		return err
	}
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}, ShippedSkills: func() []command.ShippedSkill { return shipped }}); err != nil {
		return err
	}
	cmds, err := api.NewCommand(reg).List(ctx, connect.NewRequest(&v1.ListCommandsRequest{IncludeUnavailable: true}))
	if err != nil {
		return err
	}
	// Availability is state: the mock computes it for the context it is asked about.
	for _, c := range cmds.Msg.Commands {
		c.Available = false
	}

	dir, err := os.MkdirTemp("", "mockgen")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	st, err := settings.Open(ctx, settings.Options{Path: filepath.Join(dir, "settings.toml")})
	if err != nil {
		return err
	}
	defer st.Close()
	listed := reg.List(command.Context{}, true)
	type action struct {
		Group      string   `json:"group"`
		Args       []string `json:"args"`
		Navigation bool     `json:"navigation,omitempty"`
	}
	actions := map[string]action{}
	infos := make([]settings.CommandInfo, len(listed))
	for i, l := range listed {
		if group, err := plugin.ArtifactActionGroup(l.Name); err == nil {
			spec, _ := pluginsdk.PageCommand(l.Name)
			args := spec.Args
			if spec.Thread {
				args = append(args, "id")
			}
			actions[l.Name] = action{Group: group, Args: args}
		}
		infos[i] = settings.CommandInfo{
			Name: l.Name, Title: l.Title, Description: l.Description, Category: l.Category, Keybindings: l.DefaultKeybindings,
			NoKeybinding: l.NoKeybinding, KeybindingsYield: l.KeybindingsYield,
		}
	}
	// Navigation is a page operation, outside the command registry.
	for _, c := range pluginsdk.Capabilities() {
		for _, name := range c.PageOnly {
			if group, ok := plugin.ArtifactNavigationGroup(name); ok {
				spec, _ := pluginsdk.PageCommand(name)
				actions[name] = action{Group: group, Args: spec.Args, Navigation: true}
			}
		}
	}
	st.SetCommands(infos)
	schema, err := api.NewSettings(st).GetSchema(ctx, connect.NewRequest(&v1.GetSettingsSchemaRequest{}))
	if err != nil {
		return err
	}

	if err := os.MkdirAll(out, 0o755); err != nil {
		return err
	}
	decl, err := declared(reg, listed)
	if err != nil {
		return err
	}
	checks, err := settings.FieldChecks()
	if err != nil {
		return err
	}
	rules := SettingsRules{Chords: command.Syntax(), FieldChecks: checks, SnoozePullRequestEvents: settings.SnoozePullRequestEvents}
	caps, err := capabilities(ctx, reg)
	if err != nil {
		return err
	}
	return errors.Join(
		write(filepath.Join(out, "commands.json"), cmds.Msg),
		write(filepath.Join(out, "settings-schema.json"), schema.Msg),
		writeJSON(filepath.Join(out, "commands-declared.json"), decl),
		writeJSON(filepath.Join(out, "settings-rules.json"), rules),
		writeJSON(filepath.Join(out, "models.json"), models()),
		writeJSON(filepath.Join(out, "capabilities.json"), caps),
		writeJSON(filepath.Join(out, "plugin-facts.json"), plugin.HostFactNames()),
		writeJSON(filepath.Join(out, "artifact-groups.json"), page.ArtifactGroups()),
		writeJSON(filepath.Join(out, "artifact-events.json"), api.ArtifactEventSources()),
		writeJSON(filepath.Join(out, "artifact-actions.json"), actions),
	)
}

// SettingsRules is how the settings store validates a value beyond the schema: the chord
// syntax keybindings are parsed with, and which named check each field runs (the mock
// ports each check by name).
type SettingsRules struct {
	Chords                  command.ChordSyntax `json:"chords"`
	FieldChecks             map[string]string   `json:"fieldChecks"`
	SnoozePullRequestEvents []string            `json:"snoozePullRequestEvents"`
}

// Models is internal/model's registry: the models in display order, the retired ones with
// their replacements, and the defaults; and the effort levels offered, the retired ones
// with theirs.
type Models struct {
	Models              []Model           `json:"models"`
	Retired             map[string]string `json:"retired"`
	Efforts             []Effort          `json:"efforts"`
	RetiredEfforts      map[string]string `json:"retiredEfforts"`
	Default             string            `json:"default"`
	UtilityDefault      string            `json:"utilityDefault"`
	EmberDefault        string            `json:"emberDefault"`
	EmberWorkersDefault string            `json:"emberWorkersDefault"`
}

// Effort is one offered effort level and its label.
type Effort struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// Model is one entry of the registry.
type Model struct {
	Value         string `json:"value"`
	Label         string `json:"label"`
	ContextWindow int64  `json:"contextWindow"`
}

func models() Models {
	out := Models{
		Retired: model.Retired(), Default: model.Default, UtilityDefault: model.UtilityDefault,
		EmberDefault: model.EmberDefault, EmberWorkersDefault: model.EmberWorkersDefault,
		RetiredEfforts: model.RetiredEfforts(),
	}
	for _, v := range model.EffortValues() {
		out.Efforts = append(out.Efforts, Effort{Value: v, Label: model.EffortLabel(v)})
	}
	labels := model.Labels()
	for i, v := range model.Values() {
		out.Models = append(out.Models, Model{Value: v, Label: labels[i], ContextWindow: model.ContextWindow(v)})
	}
	return out
}

// mockHome is the mock's fake home (gui/frontend/mock/filesystem.ts HOME): the shipped
// skills' paths are under its config home, as a daemon there would list them.
const mockHome = "/Users/dev"

// shippedSkills is the skills every thread gets, at the paths a daemon in mockHome gives them.
func shippedSkills() ([]command.ShippedSkill, error) {
	list, err := skills.Shipped(filepath.Join(mockHome, ".code-foundry", "claude", skills.SkillsDir))
	if err != nil {
		return nil, err
	}
	out := make([]command.ShippedSkill, len(list))
	for i, s := range list {
		out[i] = command.ShippedSkill{Name: s.Name, Purpose: s.Purpose, Path: s.Path}
	}
	return out, nil
}

// Capabilities is what daemon.capabilities says that holds for every daemon of this build:
// each group's line in the index, and the JSON of the groups it writes by hand (rendering,
// the panel's prose, the shipped skills). The mock composes the groups that follow state
// (its commands, plugins, settings, memory, presence) around them.
type Capabilities struct {
	// Groups are the index's lines, in order: each group's name and description.
	Groups []command.CapabilityRow `json:"groups"`
	// Details are each group's --group JSON, as a daemon with no backends answers it (a group
	// that needs one it has not is left out).
	Details map[string]json.RawMessage `json:"details"`
	// Texts are each group's --group text, likewise.
	Texts map[string]string `json:"texts"`
}

// capabilities runs daemon.capabilities, its index and each --group, on reg.
func capabilities(ctx context.Context, reg *command.Registry) (Capabilities, error) {
	out := Capabilities{Details: map[string]json.RawMessage{}, Texts: map[string]string{}}
	for _, g := range command.CapabilityGroups() {
		res, err := reg.Invoke(ctx, command.Context{}, "daemon.capabilities", map[string]string{"group": g})
		if err != nil {
			continue // a group read from a backend mockgen has not (settings): the mock's own
		}
		js, err := res.EncodeJSON()
		if err != nil {
			return out, err
		}
		out.Details[g] = json.RawMessage(js)
		out.Texts[g] = res.Message
	}
	res, err := reg.Invoke(ctx, command.Context{}, "daemon.capabilities", nil)
	if err != nil {
		return out, fmt.Errorf("daemon.capabilities: %w", err)
	}
	idx, ok := res.JSON.(command.CapabilitiesIndex)
	if !ok {
		return out, fmt.Errorf("daemon.capabilities: JSON is %T", res.JSON)
	}
	out.Groups = idx.Groups
	return out, nil
}

// Declared is what the registry declares about its commands that CommandService.List does
// not send, because only Invoke needs it: how args bind to the caller's context and
// resolve as ids, the confirmation, and what a page may run unasked. Where the daemon
// computes something when asked (a func on the Command), the name says so and the mock
// supplies it.
type Declared struct {
	Commands map[string]DeclaredCommand `json:"commands"`
	// IDKinds are each id kind's prefix and noun (resolve.go idKinds), for suffix resolution.
	IDKinds map[string]DeclaredIDKind `json:"idKinds"`
	// MinIDSuffix is the shortest suffix an id arg resolves.
	MinIDSuffix int `json:"minIdSuffix"`
}

// DeclaredIDKind is one kind of id.
type DeclaredIDKind struct {
	Prefix string `json:"prefix"`
	Noun   string `json:"noun"`
}

// DeclaredCommand is one command's part of Declared. Empty fields are left out.
type DeclaredCommand struct {
	// Confirm is the confirmation template ({arg} placeholders); set, the command asks.
	Confirm      string `json:"confirm,omitempty"`
	ConfirmLabel string `json:"confirmLabel,omitempty"`
	ConfirmTone  string `json:"confirmTone,omitempty"`
	// BindConfirm names the arg the confirmation fills in with a digest of its message.
	BindConfirm string `json:"bindConfirm,omitempty"`
	// Page is what a page's call may do unasked: "runs" (asks), "drives" or "state".
	Page string `json:"page"`
	// NoKeybinding and KeybindingsYield are the Command's fields of those names.
	NoKeybinding     bool `json:"noKeybinding,omitempty"`
	KeybindingsYield bool `json:"keybindingsYield,omitempty"`
	// Computed names the funcs the Command sets, which follow state: "when",
	// "whyUnavailable", "title", "confirm", "confirmLabel", "confirmIf", "confirmBind",
	// "pageDetail".
	Computed []string               `json:"computed,omitempty"`
	Args     map[string]DeclaredArg `json:"args,omitempty"`
}

// DeclaredArg is one arg's part: only args with something to say are listed.
type DeclaredArg struct {
	// Context is the context field the arg defaults from and stands in for: "terminal",
	// "thread", "project" or "worktree".
	Context string `json:"context,omitempty"`
	// Required: the spec's own word. The listing sends a required context-bound arg as
	// not required, since a caller with a context may leave it out.
	Required bool `json:"required,omitempty"`
	// ID is the kind of id the arg holds (a key of Declared.IDKinds).
	ID     string `json:"id,omitempty"`
	IDList bool   `json:"idList,omitempty"`
	// EnumFunc: the choices are computed when asked. EnumMiss: so is the refusal of a
	// value that is not one of them.
	EnumFunc      bool `json:"enumFunc,omitempty"`
	EnumMiss      bool `json:"enumMiss,omitempty"`
	PageAsks      bool `json:"pageAsks,omitempty"`
	PageShowsSize bool `json:"pageShowsSize,omitempty"`
}

var contextNames = map[command.ContextField]string{
	command.ContextTerminal: "terminal", command.ContextThread: "thread",
	command.ContextProject: "project", command.ContextWorktree: "worktree",
}

var pageNames = map[command.PageClass]string{
	command.PageRuns: "runs", command.PageDrives: "drives", command.PageState: "state",
}

var idNames = map[command.IDKind]string{
	command.ThreadID: "thread", command.RunID: "run", command.SubscriptionID: "subscription",
	command.TerminalID: "terminal", command.EmberTaskID: "emberTask", command.ProjectID: "project",
	command.TabID: "tab", command.PaneID: "pane", command.SplitID: "split", command.SpaceID: "space",
	command.DraftID: "draft", command.NotificationID: "notification",
}

func declared(reg *command.Registry, listed []command.Listed) (Declared, error) {
	out := Declared{Commands: map[string]DeclaredCommand{}, IDKinds: map[string]DeclaredIDKind{}, MinIDSuffix: command.MinIDSuffix}
	for kind, name := range idNames {
		prefix, noun := command.IDKindInfo(kind)
		out.IDKinds[name] = DeclaredIDKind{Prefix: prefix, Noun: noun}
	}
	for _, l := range listed {
		c, _ := reg.Get(l.Name)
		d := DeclaredCommand{
			Confirm: c.Confirm, ConfirmLabel: c.ConfirmLabel, ConfirmTone: c.ConfirmTone, BindConfirm: c.BindConfirm,
			Page: pageNames[c.Page], NoKeybinding: c.NoKeybinding, KeybindingsYield: c.KeybindingsYield,
		}
		for name, set := range map[string]bool{
			"when": c.When != nil, "whyUnavailable": c.WhyUnavailable != nil, "title": c.DynamicTitle != nil,
			"confirm": c.DynamicConfirm != nil, "confirmLabel": c.DynamicConfirmLabel != nil, "confirmIf": c.ConfirmIf != nil,
			"confirmBind": c.ConfirmBind != nil, "pageDetail": c.PageDetail != nil,
		} {
			if set {
				d.Computed = append(d.Computed, name)
			}
		}
		slices.Sort(d.Computed)
		for _, a := range c.Args {
			da := DeclaredArg{
				Context: contextNames[a.Context], Required: a.Required, IDList: a.IDList, EnumFunc: a.EnumFunc != nil, EnumMiss: a.EnumMiss != nil,
				PageAsks: a.PageAsks, PageShowsSize: a.PageShowsSize,
			}
			if a.ID != command.NoID {
				name, ok := idNames[a.ID]
				if !ok {
					return out, fmt.Errorf("%s --%s: id kind %d has no name in cmd/mockgen", c.Name, a.Name, a.ID)
				}
				da.ID = name
			}
			if da != (DeclaredArg{}) {
				if d.Args == nil {
					d.Args = map[string]DeclaredArg{}
				}
				d.Args[a.Name] = da
			}
		}
		out.Commands[c.Name] = d
	}
	return out, nil
}

func writeJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(b, '\n'), 0o644)
}

// write encodes m as indented JSON. protojson's own spacing deliberately varies between
// builds, so the indenting is encoding/json's: an unchanged registry writes the same bytes.
func write(path string, m proto.Message) error {
	b, err := protojson.Marshal(m)
	if err != nil {
		return err
	}
	var buf bytes.Buffer
	if err := json.Indent(&buf, b, "", "  "); err != nil {
		return err
	}
	buf.WriteByte('\n')
	return os.WriteFile(path, buf.Bytes(), 0o644)
}
