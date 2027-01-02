package pluginsdk

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"path"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// ManifestFile is the manifest's file name inside a plugin's package directory.
const ManifestFile = "plugin.json"

// ProtocolVersion is the version of everything between a plugin and Code Foundry: the
// manifest, the messages between the host and an executable, and what a page may use. A
// Code Foundry runs the plugins that were made for its own version, and no others.
const ProtocolVersion = 2

// Manifest is plugin.json: what a plugin is and everything it contributes. The host
// reads it before it runs anything (consent, listing, commands that stay listed while
// the plugin is down); initialize may narrow it, never widen it.
type Manifest struct {
	// Name is the plugin's id and its directory's name, lower-case letters, digits and
	// single hyphens, a letter first, at most 64 characters. Its commands are
	// plugin.<name>.<command>, its surfaces' plugin.<name>.show.<surface>, its facts <name>.<key>,
	// so a name that Code Foundry has there itself (list, thread, settings, …) is refused.
	Name string `json:"name"`
	// DisplayName is shown in lists and as the commands' palette group (default Name).
	DisplayName string `json:"displayName,omitempty"`
	// Version is a strict semantic version without a leading v ("0.3.0", "1.0.0-rc.1").
	Version string `json:"version"`
	// Description says what the plugin does, in at most 300 characters.
	Description string `json:"description,omitempty"`
	// Protocol is the version that the plugin was made for: ProtocolVersion. A plugin with
	// another number, or with none, stays installed and is not started until it is updated.
	Protocol int `json:"protocol"`
	// MinHostVersion is the oldest Code Foundry this version runs on: a strict semantic
	// version without a leading v ("0.31.0"). Empty: any. An older Code Foundry neither
	// installs nor updates to this version, and does not start it. A development build of
	// Code Foundry runs anything; a tip build counts as the release it is built towards.
	MinHostVersion string `json:"minHostVersion,omitempty"`
	// Exec is the argv the host starts. Exec[0] containing a slash is relative to the
	// package directory and must stay inside it; a bare name ("python3", "node") is
	// looked up on PATH. Omit for a frontend-only package (every surface has Entry).
	Exec []string `json:"exec,omitempty"`
	// SessionEnv makes a new Claude session wait a moment, while the plugin starts, for its
	// first Host.SetEnvironment. A plugin that has set one before is waited for anyway.
	SessionEnv bool `json:"sessionEnv,omitempty"`
	// Background keeps an open page of a plugin without an executable running while its tab
	// is hidden, within the user's limits.
	Background bool `json:"background,omitempty"`
	// Commands become plugin.<name>.<command> in the host's command registry: palette
	// entries and `code-foundry plugin <name> <command>` CLI verbs.
	Commands []CommandSpec `json:"commands,omitempty"`
	// Surfaces are the plugin's pages (tabs in the window's panes).
	Surfaces []SurfaceSpec `json:"surfaces,omitempty"`
	// Wakes are the events an agent's thread may subscribe to (wake.go): `code-foundry
	// thread subscribe --plugin <name>/<wake>`. The plugin fires them (Host.FireWake).
	Wakes []WakeSpec `json:"wakes,omitempty"`
	// Skills is a folder of the package ("skills") whose subfolders with a SKILL.md are
	// Claude Code skills that every thread loads while the plugin is enabled (skills.go):
	// at most 10. The folder named like the plugin is the skill /<plugin>, any other
	// /<plugin>-<folder>.
	Skills string `json:"skills,omitempty"`
}

// CommandSpec declares one plugin command.
type CommandSpec struct {
	// Name is one or more dotted kebab-case segments ("greet", "run.rerun-failed").
	Name string `json:"name"`
	// Title is what the palette and the menus call it, in at most MaxTitle characters.
	Title string `json:"title"`
	// Description says what it does: the command's help text.
	Description string `json:"description,omitempty"`
	// When is an availability predicate over host facts, evaluated by the host: where it
	// does not hold the command is listed as unavailable (and says why when run).
	When string `json:"when,omitempty"`
	// Confirm makes the command destructive: the host asks the user with this text first
	// ({arg} placeholders allowed), unless who runs it answers: the CLI's --yes, ConfirmYes.
	Confirm string `json:"confirm,omitempty"`
	// TimeoutSeconds bounds one invocation (default 30, at most 600).
	TimeoutSeconds int `json:"timeoutSeconds,omitempty"`
	// Args are its arguments: the CLI's flags, and what the palette asks for.
	Args []ArgSpec `json:"args,omitempty"`
	// Menus are the app's menus that offer the command for the item they belong to: a
	// thread's (MenuThread) or a pull request's (MenuPR). The command needs an arg
	// of the matching context (thread, pr), which the host fills with the item clicked.
	// Where its when clause does not hold for that item the menu leaves it out.
	Menus []pageapi.PluginMenu `json:"menus,omitempty"`
	// Rows offer the command again with some of its arguments given, each in a palette row that
	// can have a key of its own: "Show Failed Runs" beside "Show Runs".
	Rows []CommandRow `json:"rows,omitempty"`
}

// CommandRow is one more palette row of a command: the command with these arguments.
type CommandRow struct {
	// Args are what the row gives, by name, as strings: "true", "failed".
	Args map[string]string `json:"args"`
	// Title is the row's title, in at most MaxTitle characters.
	Title string `json:"title"`
	// Description says what the row does, when that is not what the command's says.
	Description string `json:"description,omitempty"`
}

// Menus a command can be offered in.
const (
	// MenuThread is the menu of a thread, on its tab and in the sidebar.
	MenuThread pageapi.PluginMenu = "thread"
	// MenuPR is the menu of a pull request.
	MenuPR pageapi.PluginMenu = "pr"
)

// ArgType is what the text of a command's argument stands for. Values travel as strings.
type ArgType string

func (ArgType) Values() []string {
	return []string{string(ArgString), string(ArgBool), string(ArgInt), string(ArgEnum), string(ArgPath)}
}

// Arg types.
const (
	// ArgString is any text. An arg without a type is one.
	ArgString ArgType = "string"
	// ArgBool is true or false.
	ArgBool ArgType = "bool"
	// ArgInt is a whole number.
	ArgInt ArgType = "int"
	// ArgEnum is one of the values in ArgSpec.Enum.
	ArgEnum ArgType = "enum"
	// ArgPath is a path: absolute, or under ~/ in a default.
	ArgPath ArgType = "path"
)

// ArgContext is what of the caller an argument is when nobody gives it: its active thread,
// project, worktree, terminal or pull request.
type ArgContext string

func (ArgContext) Values() []string {
	return []string{string(ArgContextThread), string(ArgContextProject), string(ArgContextWorktree), string(ArgContextTerminal), string(ArgContextPR)}
}

// Arg contexts. A pr arg's value is "owner/name#123": the pull request tab the caller is
// on, else the first pull request of its thread (its branch's, else the newest it linked).
const (
	// ArgContextThread is the id of the active thread.
	ArgContextThread ArgContext = "thread"
	// ArgContextProject is the id of the active project.
	ArgContextProject ArgContext = "project"
	// ArgContextWorktree is the folder of the active checkout.
	ArgContextWorktree ArgContext = "worktree"
	// ArgContextTerminal is the id of the active terminal.
	ArgContextTerminal ArgContext = "terminal"
	// ArgContextPR is a pull request, as owner/name#123.
	ArgContextPR ArgContext = "pr"
)

// ArgSpec declares one command argument. Values travel as strings.
type ArgSpec struct {
	// Name is kebab-case; it is also the CLI flag.
	Name string  `json:"name"`
	Type ArgType `json:"type,omitempty"` // ArgString when left out
	// Description says what it is for: the flag's help text.
	Description string `json:"description,omitempty"`
	// Required: the command is refused without it. A required arg has no Default.
	Required bool `json:"required,omitempty"`
	// Enum are the values that an ArgEnum has, and only that.
	Enum []string `json:"enum,omitempty"`
	// Default is the value when nobody gives one. Without it the arg is then absent.
	Default string `json:"default,omitempty"`
	// Positional args also take bare words on the CLI, in declaration order.
	Positional bool `json:"positional,omitempty"`
	// Context is set for string and path args only.
	Context ArgContext `json:"context,omitempty"`
}

// Surface scopes: what one instance of a surface is for.
const (
	// ScopeGlobal: one for the whole app.
	ScopeGlobal pageapi.PluginScope = "global"
	// ScopeThread: one for each thread, and what a surface without a scope has.
	ScopeThread pageapi.PluginScope = "thread"
	// ScopeProject: one for each project.
	ScopeProject pageapi.PluginScope = "project"
	// ScopeWorkspace: one for each workspace.
	ScopeWorkspace pageapi.PluginScope = "workspace"
	// ScopeWorktree: one for each checkout.
	ScopeWorktree pageapi.PluginScope = "worktree"
	// ScopePR: one for each pull request.
	ScopePR pageapi.PluginScope = "pr"
	// ScopeItem: one for each item of the plugin's own, by the id that it opens it with.
	ScopeItem pageapi.PluginScope = "item"
	// ScopeFile: one for each file. Only a surface that stands in for the app's file view has it.
	ScopeFile pageapi.PluginScope = "file"
)

// SurfaceSpec declares one surface: an HTML page of the package.
type SurfaceSpec struct {
	// Entry is the page's document under ui/ ("ui/index.html").
	Entry string `json:"entry"`
	// ID is the surface's name in the plugin (Plugin.Surfaces), by the rule of Manifest.Name.
	ID string `json:"id"`
	// Title is what its tab is called, in at most MaxTitle characters.
	Title string `json:"title"`
	// PreferenceVersion is the schema of this surface's saved page preferences.
	// Increment it when a new version cannot read the previous format.
	PreferenceVersion uint32 `json:"preferenceVersion,omitempty"`
	// Icon is a lucide icon name (unknown names fall back).
	Icon  string              `json:"icon,omitempty"`
	Scope pageapi.PluginScope `json:"scope,omitempty"` // default ScopeThread
	// When is an availability predicate, as CommandSpec.When has it: where it does not hold the
	// surface is not offered, and an open one closes (CloseUnavailable).
	When string `json:"when,omitempty"`
	// Provides offers this surface in Settings in place of a view of the app's own, such as its
	// Diff tab: the user chooses who draws it. reference/views.md of the plugin skill lists the
	// views by the word to write here, with the scope that each needs.
	Provides string `json:"provides,omitempty"`
	// Files are the files that a surface with provides "file" is for, by globs on a file's name
	// such as *.csv: * is any run of characters, ? is one, case does not count. Other files are
	// drawn as if no plugin were chosen. None is every file. hostkit.FileGlobProblem has the rules.
	Files []string `json:"files,omitempty"`
	// Gallery: a surface with provides "file" draws the app's Gallery tabs too, several images
	// with their captions (snapshot.model.images). Without it the built-in file viewer draws them.
	Gallery bool `json:"gallery,omitempty"`
}

func validCommandName(name string) bool {
	for part := range strings.SplitSeq(name, ".") {
		if !hostkit.ValidName(part) {
			return false
		}
	}
	return true
}

var (
	iconPattern   = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
	placeholderRE = regexp.MustCompile(`\{([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\}`)
	// semverPattern is semver.org's strict pattern, without a leading v.
	semverPattern = regexp.MustCompile(`^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)` +
		`(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?` +
		`(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$`)
)

// Limits on manifest fields.
const (
	maxDisplayName    = 60
	maxDescription    = 300
	maxCommands       = 100
	maxRows           = 20
	maxSurfaces       = 20
	defaultTimeout    = 30
	maxTimeoutSeconds = 600
)

// MaxTitle is how many characters a title may have: a command's, a surface's or a wake source's
// in the manifest, a page's (Page.Title) and the label of an action of it.
const MaxTitle = 80

// parseManifest decodes plugin.json. Unknown fields are not an error (forward
// compatibility); they come back as warnings ("commands[1].keybindings: unknown field").
// The manifest is not validated: call validate.
func parseManifest(data []byte) (Manifest, []string, error) {
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return Manifest{}, nil, fmt.Errorf("%s: %w", ManifestFile, err)
	}
	var warnings []string
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err == nil {
		warnings = unknownFields("", raw, Manifest{})
		warnings = append(warnings, unknownInList("commands", raw["commands"], CommandSpec{})...)
		warnings = append(warnings, unknownInList("surfaces", raw["surfaces"], SurfaceSpec{})...)
		warnings = append(warnings, unknownInList("wakes", raw["wakes"], WakeSpec{})...)
		var wakes []map[string]json.RawMessage
		if json.Unmarshal(raw["wakes"], &wakes) == nil {
			for i, w := range wakes {
				warnings = append(warnings, unknownInList(fmt.Sprintf("wakes[%d].args", i), w["args"], WakeArgSpec{})...)
			}
		}
		var cmds []map[string]json.RawMessage
		if json.Unmarshal(raw["commands"], &cmds) == nil {
			for i, c := range cmds {
				warnings = append(warnings, unknownInList(fmt.Sprintf("commands[%d].args", i), c["args"], ArgSpec{})...)
				warnings = append(warnings, unknownInList(fmt.Sprintf("commands[%d].rows", i), c["rows"], CommandRow{})...)
			}
		}
	}
	return m, warnings, nil
}

func unknownIn(prefix string, data json.RawMessage, schema any) []string {
	var raw map[string]json.RawMessage
	if json.Unmarshal(data, &raw) != nil {
		return nil
	}
	return unknownFields(prefix+".", raw, schema)
}

func unknownInList(prefix string, data json.RawMessage, schema any) []string {
	var list []json.RawMessage
	if len(data) == 0 || json.Unmarshal(data, &list) != nil {
		return nil
	}
	var out []string
	for i, item := range list {
		out = append(out, unknownIn(fmt.Sprintf("%s[%d]", prefix, i), item, schema)...)
	}
	return out
}

// unknownFields lists the keys of raw that schema's JSON tags do not name.
func unknownFields(prefix string, raw map[string]json.RawMessage, schema any) []string {
	known := jsonFieldNames(schema)
	var out []string
	for k := range raw {
		if !slices.Contains(known, k) {
			out = append(out, prefix+k+": unknown field")
		}
	}
	sort.Strings(out)
	return out
}

// jsonFieldNames returns the JSON names of a manifest struct's fields. Kept by hand
// beside the types (manifest_test.go checks them against the struct tags).
func jsonFieldNames(schema any) []string {
	switch schema.(type) {
	case Manifest:
		return []string{"name", "displayName", "version", "description", "protocol", "minHostVersion", "exec", "sessionEnv", "background", "commands", "surfaces", "wakes", "skills"}
	case CommandSpec:
		return []string{"name", "title", "description", "when", "confirm", "timeoutSeconds", "args", "menus", "rows"}
	case CommandRow:
		return []string{"args", "title", "description"}
	case ArgSpec:
		return []string{"name", "type", "description", "required", "enum", "default", "positional", "context"}
	case SurfaceSpec:
		return []string{"entry", "id", "title", "preferenceVersion", "icon", "scope", "when", "provides", "files", "gallery"}
	case WakeSpec:
		return []string{"name", "title", "description", "args"}
	case WakeArgSpec:
		return []string{"name", "type", "description", "required", "enum", "default", "context"}
	}
	return nil
}

// LoadManifest parses and validates plugin.json.
func LoadManifest(data []byte) (Manifest, []string, error) {
	m, warnings, err := parseManifest(data)
	if err != nil {
		return Manifest{}, nil, err
	}
	if err := m.validate(); err != nil {
		return m, warnings, err
	}
	return m, warnings, nil
}

// validate checks the manifest's shape. The error joins one error per problem, each
// naming its field ("commands[0].args[1].type: …").
func (m Manifest) validate() error {
	var errs []error
	bad := func(field, format string, a ...any) {
		errs = append(errs, fmt.Errorf("%s: %s", field, fmt.Sprintf(format, a...)))
	}
	switch {
	case !hostkit.ValidName(m.Name):
		bad("name", "%q %s", m.Name, hostkit.NameRule)
	case hostkit.ReservedName(m.Name):
		bad("name", "%q is reserved for Code Foundry's own commands and facts", m.Name)
	}
	if !semverPattern.MatchString(m.Version) {
		bad("version", "%q is not a semantic version (1.2.3, no leading v)", m.Version)
	}
	if m.MinHostVersion != "" && !semverPattern.MatchString(m.MinHostVersion) {
		bad("minHostVersion", "%q is not a semantic version (0.31.0, no leading v)", m.MinHostVersion)
	}
	if utf8.RuneCountInString(m.DisplayName) > maxDisplayName {
		bad("displayName", "longer than %d characters", maxDisplayName)
	}
	if utf8.RuneCountInString(m.Description) > maxDescription {
		bad("description", "longer than %d characters", maxDescription)
	}
	if m.Protocol != ProtocolVersion {
		bad("protocol", "must be %d, the version that the plugin is made for", ProtocolVersion)
	}
	if len(m.Exec) == 0 && len(m.Surfaces) > 0 && m.Surfaces[0].Entry != "" {
		if len(m.Commands) > 0 || len(m.Wakes) > 0 {
			bad("exec", "commands and wakes need an executable")
		}
	} else if err := validateExec(m.Exec); err != nil {
		bad("exec", "%v", err)
	}
	if len(m.Commands) > maxCommands {
		bad("commands", "more than %d", maxCommands)
	}
	seen := map[string]bool{}
	for i, c := range m.Commands {
		f := fmt.Sprintf("commands[%d]", i)
		switch {
		case !validCommandName(c.Name):
			bad(f+".name", "%q: each part between the dots %s", c.Name, hostkit.NameRule)
		case c.Name == "show" || strings.HasPrefix(c.Name, "show."):
			bad(f+".name", "%q is reserved for surfaces", c.Name)
		case seen[c.Name]:
			bad(f+".name", "%q declared twice", c.Name)
		}
		seen[c.Name] = true
		if c.Title == "" || utf8.RuneCountInString(c.Title) > MaxTitle {
			bad(f+".title", "required, at most %d characters", MaxTitle)
		}
		if c.TimeoutSeconds < 0 || c.TimeoutSeconds > maxTimeoutSeconds {
			bad(f+".timeoutSeconds", "must be 0 (default %d) to %d", defaultTimeout, maxTimeoutSeconds)
		}
		args := map[string]bool{}
		for j, a := range c.Args {
			af := fmt.Sprintf("%s.args[%d]", f, j)
			if err := a.validate(); err != nil {
				bad(af, "%v", err)
			}
			if args[a.Name] {
				bad(af+".name", "%q declared twice", a.Name)
			}
			args[a.Name] = true
		}
		for _, ph := range placeholderRE.FindAllStringSubmatch(c.Confirm, -1) {
			if !args[ph[1]] {
				bad(f+".confirm", "names unknown arg %q", ph[1])
			}
		}
		validateMenus(f, c, bad)
		validateRows(f, c, bad)
	}
	if len(m.Surfaces) > maxSurfaces {
		bad("surfaces", "more than %d", maxSurfaces)
	}
	ids := map[string]bool{}
	for i, s := range m.Surfaces {
		f := fmt.Sprintf("surfaces[%d]", i)
		if !hostkit.AssetPath(s.Entry) || path.Ext(s.Entry) != ".html" {
			bad(f+".entry", "expected a package path such as ui/index.html")
		}
		if !hostkit.ValidName(s.ID) {
			bad(f+".id", "%q %s", s.ID, hostkit.NameRule)
		} else if ids[s.ID] {
			bad(f+".id", "%q declared twice", s.ID)
		}
		ids[s.ID] = true
		if s.Title == "" || utf8.RuneCountInString(s.Title) > MaxTitle {
			bad(f+".title", "required, at most %d characters", MaxTitle)
		}
		if s.Icon != "" && !iconPattern.MatchString(s.Icon) {
			bad(f+".icon", "%q is not a lucide icon name", s.Icon)
		}
		if s.Provides != "" {
			if role, ok := hostkit.ViewRoleNamed(s.Provides); !ok {
				if instead, retired := retiredViews[s.Provides]; retired {
					bad(f+".provides", "%q is no more: %s", s.Provides, instead)
				} else {
					bad(f+".provides", "unknown view %q", s.Provides)
				}
			} else if !slices.Contains(role.Scopes, s.Scope) || s.When != "" {
				bad(f+".provides", "%q needs %s and no when clause", s.Provides, scopeChoice(role.Scopes))
			}
		}
		// Only the app's File tabs have a file to give: a file surface has no tab of its own.
		if s.Scope == ScopeFile && s.Provides != hostkit.ViewFile {
			bad(f+".scope", "file is the scope of a surface with provides %q", hostkit.ViewFile)
		}
		if s.Scope != "" && !known(s.Scope) {
			bad(f+".scope", "unknown scope %q", s.Scope)
		}
		validateFiles(f, s, bad)
		if s.Gallery && s.Provides != hostkit.ViewFile {
			bad(f+".gallery", "only a surface with provides %q draws the app's Gallery tabs", hostkit.ViewFile)
		}
	}
	validateWakes(m.Wakes, bad)
	if m.Skills != "" {
		if err := validateSkillsDir(m.Skills); err != nil {
			bad("skills", "%v", err)
		}
	}
	return errors.Join(errs...)
}

// validateMenus checks a command's menus: known, once each, and an arg for each menu's item.
func validateMenus(f string, c CommandSpec, bad func(field, format string, a ...any)) {
	seen := map[pageapi.PluginMenu]bool{}
	for _, menu := range c.Menus {
		switch {
		case !known(menu):
			bad(f+".menus", "unknown menu %q (thread or pr)", menu)
		case seen[menu]:
			bad(f+".menus", "%q listed twice", menu)
		default:
			// A menu is called as the context of the arg that takes its item.
			if !slices.ContainsFunc(c.Args, func(a ArgSpec) bool { return a.Context == ArgContext(menu) }) {
				bad(f+".menus", "%q needs an arg with context %q, which takes the %s clicked", menu, menu, menuNoun[menu])
			}
		}
		seen[menu] = true
	}
}

// validateRows checks a command's rows: a title, and at least one argument that the command has
// and that takes the value.
func validateRows(f string, c CommandSpec, bad func(field, format string, a ...any)) {
	if len(c.Rows) > maxRows {
		bad(f+".rows", "more than %d", maxRows)
	}
	for i, r := range c.Rows {
		rf := fmt.Sprintf("%s.rows[%d]", f, i)
		if r.Title == "" || utf8.RuneCountInString(r.Title) > MaxTitle {
			bad(rf+".title", "required, at most %d characters", MaxTitle)
		}
		if len(r.Args) == 0 {
			bad(rf+".args", "required: a row without arguments is the command itself")
		}
		if slices.ContainsFunc(c.Rows[:i], func(o CommandRow) bool { return maps.Equal(o.Args, r.Args) }) {
			bad(rf+".args", "the same as those of another row")
		}
		for _, name := range slices.Sorted(maps.Keys(r.Args)) {
			at := slices.IndexFunc(c.Args, func(a ArgSpec) bool { return a.Name == name })
			if at < 0 {
				bad(rf+".args", "unknown arg %q", name)
				continue
			}
			if err := c.Args[at].takes(r.Args[name]); err != nil {
				bad(rf+".args", "%s: %v", name, err)
			}
		}
	}
}

// takes reports whether v is a value of a in a row, where a yes or no is "true" or "false".
func (a ArgSpec) takes(v string) error {
	switch t := cmp.Or(a.Type, ArgString); {
	case v == "":
		return errors.New("empty value")
	case t == ArgBool && v != "true" && v != "false":
		return fmt.Errorf("want true or false, got %q", v)
	default:
		return hostkit.CheckArg(string(t), a.Enum, v)
	}
}

var menuNoun = map[pageapi.PluginMenu]string{MenuThread: "thread", MenuPR: "pull request"}

func validateExec(argv []string) error {
	if len(argv) == 0 || strings.TrimSpace(argv[0]) == "" {
		return errors.New("required: the argv to start")
	}
	p := argv[0]
	if !strings.Contains(p, "/") {
		return nil
	}
	if strings.HasPrefix(p, "/") || strings.HasPrefix(p, "~") {
		return fmt.Errorf("%q must be relative to the package directory", p)
	}
	if c := path.Clean(p); c == ".." || strings.HasPrefix(c, "../") {
		return fmt.Errorf("%q leaves the package directory", p)
	}
	return nil
}

func (a ArgSpec) validate() error {
	t := a.Type
	if t == "" {
		t = ArgString
	}
	switch {
	case !hostkit.ValidName(a.Name):
		return fmt.Errorf("name %q %s", a.Name, hostkit.NameRule)
	case hostkit.ReservedArgName(a.Name):
		return fmt.Errorf("name %q is reserved for a CLI flag", a.Name)
	case !known(t):
		return fmt.Errorf("unknown type %q", a.Type)
	case t == ArgEnum && len(a.Enum) == 0:
		return errors.New("an enum arg needs values")
	case t != ArgEnum && len(a.Enum) > 0:
		return errors.New("enum values on a non-enum arg")
	case a.Required && a.Default != "":
		return errors.New("a required arg cannot have a default")
	case a.Context != "" && !known(a.Context):
		return fmt.Errorf("unknown context %q", a.Context)
	case a.Context != "" && t != ArgString && t != ArgPath:
		return errors.New("a context arg must be a string or a path")
	case a.Context == ArgContextPR && t != ArgString:
		return errors.New("a pr arg is a string (owner/name#123)")
	case t == ArgEnum && a.Default != "" && !slices.Contains(a.Enum, a.Default):
		return fmt.Errorf("default %q is not one of the values", a.Default)
	case a.Default != "":
		if err := hostkit.CheckArg(string(t), a.Enum, a.Default); err != nil {
			return fmt.Errorf("default: %w", err)
		}
	}
	return nil
}

// enum is a closed set of words: a type with Values.
type enum interface {
	~string
	Values() []string
}

// known says whether v is one of its type's values.
func known[T enum](v T) bool { return slices.Contains(v.Values(), string(v)) }

// retiredViews are the roles that went (hostkit.ViewRoles), each with what a manifest says now.
var retiredViews = map[string]string{
	"pr-diff": `provide "diff", whose one surface draws the diff of a checkout and of a pull request, by its target`,
}

// scopeChoice is `scope "a"` or `scope "a" or "b"`.
func scopeChoice(scopes []pageapi.PluginScope) string {
	quoted := make([]string, len(scopes))
	for i, s := range scopes {
		quoted[i] = fmt.Sprintf("%q", s)
	}
	return "scope " + strings.Join(quoted, " or ")
}

// validateFiles checks the files a surface is for (SurfaceSpec.Files).
func validateFiles(f string, s SurfaceSpec, bad func(string, string, ...any)) {
	switch {
	case s.Files == nil:
		return
	case s.Provides != hostkit.ViewFile:
		bad(f+".files", "only a surface with provides %q says which files it is for", hostkit.ViewFile)
		return
	case len(s.Files) == 0:
		bad(f+".files", "empty: leave files out for every file")
		return
	case len(s.Files) > hostkit.MaxFileGlobs:
		bad(f+".files", "more than %d", hostkit.MaxFileGlobs)
		return
	}
	seen := map[string]bool{}
	for i, g := range s.Files {
		field := fmt.Sprintf("%s.files[%d]", f, i)
		if p := hostkit.FileGlobProblem(g); p != "" {
			bad(field, "%s", p)
		} else if seen[strings.ToLower(g)] {
			bad(field, "%q declared twice (case does not count)", g)
		}
		seen[strings.ToLower(g)] = true
	}
}
