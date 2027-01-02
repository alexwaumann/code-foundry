// Command mockgen writes what the mock daemon (gui/frontend/mock) copies from the real one
// and must never drift from: the command registry as CommandService.List answers it, and
// the settings schema as settings.get and the settings page read it, plus what the registry declares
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
	"reflect"
	"slices"
	"strings"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/model"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

func main() {
	out := flag.String("out", "gui/frontend/mock/gen", "directory to write commands.json, commands-declared.json and settings-schema.json into")
	args := flag.String("args", "gui/frontend/src/api/commandArgs.ts", "the file to write each command's argument names into, for the frontend")
	flag.Parse()
	if err := run(context.Background(), *out, *args); err != nil {
		fmt.Fprintln(os.Stderr, "mockgen:", err)
		os.Exit(1)
	}
}

// noWindows is an Emitter nothing listens to: listing never emits.
type noWindows struct{}

func (noWindows) Emit(*v1.UiIntent) int { return 0 }
func (noWindows) Windows() int          { return 0 }

func run(ctx context.Context, out, argsFile string) error {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		return err
	}
	cmds := api.DeclaredCommands(reg)
	// Availability is state: the mock computes it for the context it is asked about.
	for _, c := range cmds.Commands {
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
	listed := reg.Declared()
	st.SetCommands(settings.CommandInfos(listed))
	schema := api.NewSettings(st).Schema(ctx)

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
	rules := SettingsRules{Chords: command.Syntax(), FieldChecks: checks, SnoozePullRequestEvents: settings.SnoozePullRequestEvents, FileLists: settings.FileLists()}
	data := dataResources()
	catalog, err := commandCatalog(reg)
	if err != nil {
		return err
	}
	return errors.Join(
		os.WriteFile(argsFile, []byte(commandArgs(listed)), 0o644),
		write(filepath.Join(out, "commands.json"), cmds),
		write(filepath.Join(out, "settings-schema.json"), schema),
		writeJSON(filepath.Join(out, "commands-declared.json"), decl),
		writeJSON(filepath.Join(out, "settings-rules.json"), rules),
		writeJSON(filepath.Join(out, "models.json"), models()),
		writeJSON(filepath.Join(out, "data-resources.json"), data),
		writeJSON(filepath.Join(out, "command-catalog.json"), catalog),
		writeJSON(filepath.Join(out, "plugin-facts.json"), plugin.HostFactNames()),
		writeJSON(filepath.Join(out, "renamed.json"), renamed()),
		writeJSON(filepath.Join(out, "plugin-names.json"), pluginNames{hostkit.NameRule, hostkit.ReservedNames(), hostkit.ReservedArgNames()}),
	)
}

// commandCatalog is each of the daemon's own commands as command.list gives it by its name, in
// full and encoded as a page reads it. The mock lists them from it, and the plugins' from what
// they register (mock/commandList.ts).
func commandCatalog(reg *command.Registry) (json.RawMessage, error) {
	all, err := reg.Catalog(command.CatalogQuery{All: true})
	if err != nil {
		return nil, err
	}
	for i, c := range all {
		one, err := reg.Catalog(command.CatalogQuery{Name: c.Name})
		if err != nil {
			return nil, err
		}
		all[i] = one[0]
	}
	return publicrecord.Encode(pageapi.Commands{Items: all}, "command.list")
}

// renamed is what the daemon says of each name from before 1.0.0 (command.WhyGone).
func renamed() map[string]string {
	out := map[string]string{}
	for _, name := range command.OldNames() {
		out[name] = command.WhyGone(name)
	}
	return out
}

// pluginNames are the names that a manifest may not use, and the rule for the others.
type pluginNames struct {
	Rule         string   `json:"rule"`
	Reserved     []string `json:"reserved"`
	ReservedArgs []string `json:"reservedArgs"`
}

// SettingsRules is how the settings store validates a value beyond the schema: the chord
// syntax keybindings are parsed with, and which named check each field runs (the mock
// ports each check by name).
type SettingsRules struct {
	Chords                  command.ChordSyntax `json:"chords"`
	FieldChecks             map[string]string   `json:"fieldChecks"`
	SnoozePullRequestEvents []string            `json:"snoozePullRequestEvents"`
	// FileLists is how the settings file has each list.
	FileLists map[string]settings.FileList `json:"fileLists"`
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
	EmberWorkersDefault []string          `json:"emberWorkersDefault"`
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

// DataResources are the reads that a page makes, as the mock's commands of their names take
// them, and which of the pages' operations a caller without a page cannot read.
type DataResources struct {
	Resources []DataResource `json:"resources"`
	// Refused says why an operation cannot be read by a caller without a page, and Unwatched
	// why one that can be read cannot be watched.
	Refused   map[string]string `json:"refused"`
	Unwatched map[string]string `json:"unwatched"`
}

// DataResource is a read: its arguments, whether it can be watched, and the fields that select
// can name.
type DataResource struct {
	Name  string         `json:"name"`
	Doc   string         `json:"doc"`
	Watch bool           `json:"watch"`
	Args  []DataArgument `json:"args"`
	Paths []string       `json:"paths"`
}

// DataArgument is an argument of a read: its type in words (number, list of …, {…}, one of
// some values joined by " or ").
type DataArgument struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	Optional bool   `json:"optional,omitempty"`
	Doc      string `json:"doc,omitempty"`
}

// dataResources are pageapi's reads, for every caller and for one without a page.
func dataResources() DataResources {
	out := DataResources{Resources: []DataResource{}, Refused: map[string]string{}, Unwatched: map[string]string{}}
	for _, op := range pageapi.Resources() {
		r := DataResource{Name: op.Name, Doc: op.Doc, Watch: op.Watch, Args: []DataArgument{}, Paths: op.Paths()}
		for _, f := range op.CallerArgs() {
			doc := f.Doc
			if f.Type == reflect.TypeFor[pageapi.Thread]() {
				doc = "The thread's id. Yours if left out."
			}
			r.Args = append(r.Args, DataArgument{Name: f.Name, Type: argWords(f.Type), Optional: f.Optional, Doc: doc})
		}
		out.Resources = append(out.Resources, r)
	}
	for _, op := range pageapi.Operations() {
		if err := op.CheckCaller(false); err != nil {
			out.Refused[op.Name] = err.Error()
			continue
		}
		if err := op.CheckCaller(true); err != nil {
			out.Unwatched[op.Name] = err.Error()
		}
	}
	return out
}

// argWords says what an argument of type t is.
func argWords(t reflect.Type) string {
	if values := pageapi.Values(t); values != nil {
		return strings.Join(values, " or ")
	}
	switch t.Kind() {
	case reflect.Pointer:
		return argWords(t.Elem())
	case reflect.Slice:
		return "list of " + argWords(t.Elem())
	case reflect.Struct:
		var members []string
		for _, f := range pageapi.Fields(t) {
			name := f.Name
			if f.Optional {
				name = "[" + name + "]"
			}
			members = append(members, name)
		}
		return "{" + strings.Join(members, ", ") + "}"
	case reflect.Int, reflect.Int32:
		return "number"
	}
	return t.Kind().String()
}

// Declared is what the registry declares about its commands that CommandService.List does
// not send, because only Invoke needs it: how args bind to the caller's context and
// resolve as ids, and the confirmation. Where the daemon
// computes something when asked (a func on the Command), the name says so and the mock
// supplies it.
type Declared struct {
	Commands map[string]DeclaredCommand `json:"commands"`
	// IDKinds are each id kind's prefixes and noun (resolve.go idKinds), for suffix resolution.
	IDKinds map[string]DeclaredIDKind `json:"idKinds"`
	// MinIDSuffix is the shortest suffix an id arg resolves.
	MinIDSuffix int `json:"minIdSuffix"`
}

// DeclaredIDKind is one kind of id.
type DeclaredIDKind struct {
	Prefixes []string `json:"prefixes"`
	Noun     string   `json:"noun"`
}

// DeclaredCommand is one command's part of Declared. Empty fields are left out.
type DeclaredCommand struct {
	// Confirm is the confirmation template ({arg} placeholders), the question; set, the command asks.
	Confirm string `json:"confirm,omitempty"`
	// ConfirmDetail is the template of the text under the question.
	ConfirmDetail string `json:"confirmDetail,omitempty"`
	ConfirmLabel  string `json:"confirmLabel,omitempty"`
	ConfirmTone   string `json:"confirmTone,omitempty"`
	// BindConfirm names the arg the confirmation fills in with a digest of its message.
	BindConfirm string `json:"bindConfirm,omitempty"`
	// Consent: no yes up front answers it (Command.Consent).
	Consent bool `json:"consent,omitempty"`
	// SpeaksForUser: a thread's or a page's call asks the user with Confirm's question, in
	// every thread (Command.SpeaksForUser).
	SpeaksForUser bool `json:"speaksForUser,omitempty"`
	// NoKeybinding and KeybindingsYield are the Command's fields of those names.
	NoKeybinding     bool `json:"noKeybinding,omitempty"`
	KeybindingsYield bool `json:"keybindingsYield,omitempty"`
	// Internal is whose the command is: "window" or "search"; left out for everybody's.
	Internal string `json:"internal,omitempty"`
	// Computed names the funcs the Command sets, which follow state: "when",
	// "whyUnavailable", "whenUnknown", "title", "confirm", "confirmLabel", "confirmIf", "confirmBind",
	// "callDetail", "callersOwn", "cardQuestion".
	Computed []string               `json:"computed,omitempty"`
	Args     map[string]DeclaredArg `json:"args,omitempty"`
	// Rows are the Command's rows that have something to say, by their call.
	Rows map[string]DeclaredRow `json:"rows,omitempty"`
}

// DeclaredRow is one row's part: only what the listing does not send.
type DeclaredRow struct {
	NoKeybinding     bool `json:"noKeybinding,omitempty"`
	KeybindingsYield bool `json:"keybindingsYield,omitempty"`
	// Computed names the funcs the Row sets: "when", "title".
	Computed []string `json:"computed,omitempty"`
}

// DeclaredArg is one arg's part: only args with something to say are listed.
type DeclaredArg struct {
	// Context is the context field the arg defaults from and stands in for: "terminal",
	// "thread", "project", "worktree" or "pr".
	Context string `json:"context,omitempty"`
	// Required: the spec's own word. The listing sends a required context-bound arg as
	// not required, since a caller with a context may leave it out.
	Required bool `json:"required,omitempty"`
	// ID is the kind of id the arg holds (a key of Declared.IDKinds).
	ID     string `json:"id,omitempty"`
	IDList bool   `json:"idList,omitempty"`
	// EnumFunc: the choices are computed when asked. EnumMiss: so is the refusal of a
	// value that is not one of them.
	EnumFunc bool `json:"enumFunc,omitempty"`
	EnumMiss bool `json:"enumMiss,omitempty"`
	// AllowEmpty: an empty value counts as given.
	AllowEmpty bool `json:"allowEmpty,omitempty"`
	// ShowSize: an unnamed caller's question shows the value's size, not the value.
	ShowSize bool `json:"showSize,omitempty"`
	// Internal is who gives the arg: "window", or "question" for what a question carries back.
	Internal string `json:"internal,omitempty"`
}

var internalNames = map[command.Internal]string{
	command.ForWindow: "window", command.ForQuestion: "question", command.ForSearch: "search",
	command.ForUser: "user", command.ForEmber: "ember", command.ForUndo: "undo",
}

var contextNames = map[command.ContextField]string{
	command.ContextTerminal: "terminal", command.ContextThread: "thread",
	command.ContextProject: "project", command.ContextWorktree: "worktree",
	command.ContextPullRequest: "pr", command.ContextWorkspace: "workspace",
}

var idNames = map[command.IDKind]string{
	command.ThreadID: "thread", command.RunID: "run", command.SubscriptionID: "subscription",
	command.TerminalID: "terminal", command.EmberTaskID: "emberTask", command.ProjectID: "project",
	command.TabID: "tab", command.PaneID: "pane", command.PaneOrSplitID: "paneOrSplit", command.BesideID: "beside", command.SpaceID: "space",
	command.DraftID: "draft", command.NotificationID: "notification", command.ArtifactID: "artifact",
	command.RequestID: "request",
}

func declared(reg *command.Registry, listed []command.Listed) (Declared, error) {
	out := Declared{Commands: map[string]DeclaredCommand{}, IDKinds: map[string]DeclaredIDKind{}, MinIDSuffix: command.MinIDSuffix}
	for kind, name := range idNames {
		prefixes, noun := command.IDKindInfo(kind)
		out.IDKinds[name] = DeclaredIDKind{Prefixes: append([]string{}, prefixes...), Noun: noun}
	}
	for _, l := range listed {
		c, _ := reg.Get(l.Name)
		d := DeclaredCommand{
			Confirm: c.Confirm, ConfirmDetail: c.ConfirmDetail, ConfirmLabel: c.ConfirmLabel, ConfirmTone: c.ConfirmTone, BindConfirm: c.BindConfirm, Consent: c.Consent,
			SpeaksForUser: c.SpeaksForUser, NoKeybinding: c.NoKeybinding, KeybindingsYield: c.KeybindingsYield, Internal: internalNames[c.Internal],
		}
		// An undo that lets the question go where the toast shows makes whether it asks follow the caller.
		asksIf := c.ConfirmIf != nil || (c.Undo != nil && c.Undo.AskedUnlessToast)
		for name, set := range map[string]bool{
			"when": c.When != nil, "whyUnavailable": c.WhyUnavailable != nil, "whenUnknown": c.WhenUnknown != nil, "title": c.DynamicTitle != nil,
			"confirm": c.DynamicConfirm != nil, "consentParts": c.ConsentParts != nil, "confirmLabel": c.DynamicConfirmLabel != nil, "confirmIf": asksIf,
			"confirmBind": c.ConfirmBind != nil, "callDetail": c.CallDetail != nil, "callersOwn": c.CallersOwn != nil,
			"cardQuestion": c.CardQuestion != nil,
		} {
			if set {
				d.Computed = append(d.Computed, name)
			}
		}
		slices.Sort(d.Computed)
		for _, a := range c.Args {
			da := DeclaredArg{
				Context: contextNames[a.Context], Required: a.Required, IDList: a.IDList, EnumFunc: a.EnumFunc != nil, EnumMiss: a.EnumMiss != nil,
				AllowEmpty: a.AllowEmpty, ShowSize: a.ShowSize, Internal: internalNames[a.Internal],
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
		for _, r := range c.Rows {
			dr := DeclaredRow{NoKeybinding: r.NoKeybinding, KeybindingsYield: r.KeybindingsYield}
			if r.DynamicTitle != nil {
				dr.Computed = append(dr.Computed, "title")
			}
			if r.When != nil {
				dr.Computed = append(dr.Computed, "when")
			}
			if !dr.NoKeybinding && !dr.KeybindingsYield && dr.Computed == nil {
				continue
			}
			if d.Rows == nil {
				d.Rows = map[string]DeclaredRow{}
			}
			d.Rows[r.Call()] = dr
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
