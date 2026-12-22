package pluginsdk

import (
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"reflect"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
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
	// Name is the plugin's id and its directory's name, a name as every other here (ValidName)
	// and none of ReservedNames: its commands are plugin.<name>.<command>, its surfaces'
	// plugin.<name>.show.<surface>, its facts <name>.<key>.
	Name string `json:"name"`
	// DisplayName is shown in lists and as the commands' palette group (default Name).
	DisplayName string `json:"displayName,omitempty"`
	// Version is a strict semantic version without a leading v ("0.3.0", "1.0.0-rc.1").
	Version     string `json:"version"`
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
	// at most MaxSkills, each named by SkillName.
	Skills string `json:"skills,omitempty"`
}

// CommandSpec declares one plugin command.
type CommandSpec struct {
	// Name is one or more dotted kebab-case segments ("greet", "run.rerun-failed").
	Name        string `json:"name"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	// When is an availability predicate over host facts, evaluated by the host: where it
	// does not hold the command is listed as unavailable (and says why when run).
	When string `json:"when,omitempty"`
	// Confirm makes the command destructive: the host asks the user with this text first
	// ({arg} placeholders allowed), unless who runs it answers: the CLI's --yes, ConfirmYes.
	Confirm string `json:"confirm,omitempty"`
	// TimeoutSeconds bounds one invocation (default 30, at most 600).
	TimeoutSeconds int       `json:"timeoutSeconds,omitempty"`
	Args           []ArgSpec `json:"args,omitempty"`
	// Menus are the app's menus that offer the command for the item they belong to: a
	// thread's (MenuThread) or a pull request's (MenuPR). The command needs an arg
	// of the matching context (thread, pr), which the host fills with the item clicked.
	// Where its when clause does not hold for that item the menu leaves it out.
	Menus []pageapi.PluginMenu `json:"menus,omitempty"`
}

// Menus a command can be offered in.
const (
	MenuThread pageapi.PluginMenu = "thread"
	MenuPR     pageapi.PluginMenu = "pr"
)

// menuContexts is the arg context a command offered in a menu takes the menu's item in.
var menuContexts = map[pageapi.PluginMenu]ArgContext{
	MenuThread: ArgContextThread,
	MenuPR:     ArgContextPR,
}

// MenuArg is the arg that takes the item of menu: the command's first arg with the menu's
// context. False when it has none (Validate refuses such a manifest).
func (c CommandSpec) MenuArg(menu pageapi.PluginMenu) (ArgSpec, bool) {
	want, ok := menuContexts[menu]
	if !ok {
		return ArgSpec{}, false
	}
	for _, a := range c.Args {
		if a.Context == want {
			return a, true
		}
	}
	return ArgSpec{}, false
}

// ArgType is what the text of a command's argument stands for. Values travel as strings.
type ArgType string

func (ArgType) Values() []string {
	return []string{string(ArgString), string(ArgBool), string(ArgInt), string(ArgEnum), string(ArgPath)}
}

// Arg types.
const (
	ArgString ArgType = "string"
	ArgBool   ArgType = "bool"
	ArgInt    ArgType = "int"
	ArgEnum   ArgType = "enum"
	ArgPath   ArgType = "path"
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
	ArgContextThread   ArgContext = "thread"
	ArgContextProject  ArgContext = "project"
	ArgContextWorktree ArgContext = "worktree"
	ArgContextTerminal ArgContext = "terminal"
	ArgContextPR       ArgContext = "pr"
)

// ArgSpec declares one command argument. Values travel as strings.
type ArgSpec struct {
	// Name is kebab-case; it is also the CLI flag.
	Name        string   `json:"name"`
	Type        ArgType  `json:"type,omitempty"` // ArgString when left out
	Description string   `json:"description,omitempty"`
	Required    bool     `json:"required,omitempty"`
	Enum        []string `json:"enum,omitempty"`
	Default     string   `json:"default,omitempty"`
	// Positional args also take bare words on the CLI, in declaration order.
	Positional bool `json:"positional,omitempty"`
	// Context is set for string and path args only.
	Context ArgContext `json:"context,omitempty"`
}

// Surface scopes: what one instance of a surface is for.
const (
	ScopeGlobal   pageapi.PluginScope = "global"
	ScopeThread   pageapi.PluginScope = "thread"
	ScopeProject  pageapi.PluginScope = "project"
	ScopeWorktree pageapi.PluginScope = "worktree"
	ScopePR       pageapi.PluginScope = "pr"
	ScopeItem     pageapi.PluginScope = "item"
	ScopeFile     pageapi.PluginScope = "file"
)

// SurfaceSpec declares one surface: an HTML page of the package.
type SurfaceSpec struct {
	// Entry is the page's document under ui/ ("ui/index.html").
	Entry string `json:"entry"`
	ID    string `json:"id"`
	Title string `json:"title"`
	// PreferenceVersion is the schema of this surface's saved page preferences.
	// Increment it when a new version cannot read the previous format.
	PreferenceVersion uint32 `json:"preferenceVersion,omitempty"`
	// Icon is a lucide icon name (unknown names fall back).
	Icon  string              `json:"icon,omitempty"`
	Scope pageapi.PluginScope `json:"scope,omitempty"` // default ScopeThread
	When  string              `json:"when,omitempty"`
	// Provides offers this surface in Settings as a default view (ViewRoles). The
	// user chooses an implementation.
	Provides string `json:"provides,omitempty"`
}

// Views which can be provided by a surface without a when clause.
const (
	ViewPRs    = "prs"
	ViewPR     = "pr"
	ViewFile   = "file"
	ViewDiff   = "diff"
	ViewPRDiff = "pr-diff"
)

// ReservedNames are names no plugin can have: a plugin's commands stand beside the host's own
// plugin.* verbs (plugin.<name>.<command>), and its facts beside the host's in a when clause
// (<name>.<key>). Those that the host does not use yet are kept for it, since taking one later
// would take over a plugin's commands or facts.
var ReservedNames = []string{
	// The host's plugin.* verbs.
	"list", "show", "install", "uninstall", "enable", "disable", "restart", "logs", "dev",
	"reload", "surface", "act", "secrets", "update", "env", "threads", "terminals", "browse", "wakes", "new",
	"skills", "menu", "open", "copy",
	// Verbs it may get.
	"registry", "registries", "settings", "data", "trust", "get", "cache", "check", "publish",
	"build", "test", "search", "status", "info", "config",
	// The first part of the host's facts.
	"thread", "project", "workspace", "pr",
	// Those it may get.
	"terminal", "repo", "git", "app", "file", "ember", "view", "page", "tab", "pane", "space",
	"worktree", "action", "host", "plugin", "code-foundry",
}

// ReservedArgNames are the CLI flags that every command has, and those it may get. An arg may
// not use them, nor any name that starts with reservedArgPrefix.
var ReservedArgNames = []string{
	"json", "help", "h", "yes",
	"format", "quiet", "verbose", "version", "timeout", "no-input", "no-color",
}

// reservedArgPrefix starts the flags that say what the caller is looking at (--context-thread).
const reservedArgPrefix = "context-"

// MaxName is how long a name may be, in characters (ValidName).
const MaxName = 64

// ValidName is the one rule for a name in the protocol, the plugin's own as well as that of a
// surface, an argument, a wake source, a page, its actions and its requests: lower-case letters
// and digits, a letter first, with single hyphens between, at most MaxName characters. A
// command's name is one or more of them with dots between.
func ValidName(name string) bool { return len(name) <= MaxName && namePattern.MatchString(name) }

// NameRule is ValidName in words.
const NameRule = "must be lower-case letters, digits and single hyphens, a letter first, at most 64 characters"

func validCommandName(name string) bool {
	for part := range strings.SplitSeq(name, ".") {
		if !ValidName(part) {
			return false
		}
	}
	return true
}

var (
	namePattern   = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)
	iconPattern   = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
	placeholderRE = regexp.MustCompile(`\{([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\}`)
	// semverPattern is semver.org's strict pattern, without a leading v.
	semverPattern = regexp.MustCompile(`^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)` +
		`(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?` +
		`(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$`)
)

// Limits on manifest fields.
const (
	MaxDisplayName    = 60
	MaxDescription    = 300
	MaxTitle          = 80
	MaxCommands       = 100
	MaxSurfaces       = 20
	DefaultTimeout    = 30
	MaxTimeoutSeconds = 600
)

// ParseManifest decodes plugin.json. Unknown fields are not an error (forward
// compatibility); they come back as warnings ("commands[1].keybindings: unknown field").
// The manifest is not validated: call Validate.
func ParseManifest(data []byte) (Manifest, []string, error) {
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
		return []string{"name", "title", "description", "when", "confirm", "timeoutSeconds", "args", "menus"}
	case ArgSpec:
		return []string{"name", "type", "description", "required", "enum", "default", "positional", "context"}
	case SurfaceSpec:
		return []string{"entry", "id", "title", "preferenceVersion", "icon", "scope", "when", "provides"}
	case WakeSpec:
		return []string{"name", "title", "description", "args"}
	case WakeArgSpec:
		return []string{"name", "type", "description", "required", "enum", "default", "context"}
	}
	return nil
}

// LoadManifest parses and validates plugin.json.
func LoadManifest(data []byte) (Manifest, []string, error) {
	m, warnings, err := ParseManifest(data)
	if err != nil {
		return Manifest{}, nil, err
	}
	if err := m.Validate(); err != nil {
		return m, warnings, err
	}
	return m, warnings, nil
}

// Validate checks the manifest's shape. The error joins one error per problem, each
// naming its field ("commands[0].args[1].type: …").
func (m Manifest) Validate() error {
	var errs []error
	bad := func(field, format string, a ...any) {
		errs = append(errs, fmt.Errorf("%s: %s", field, fmt.Sprintf(format, a...)))
	}
	switch {
	case !ValidName(m.Name):
		bad("name", "%q %s", m.Name, NameRule)
	case slices.Contains(ReservedNames, m.Name):
		bad("name", "%q is reserved for Code Foundry's own commands and facts", m.Name)
	}
	if !semverPattern.MatchString(m.Version) {
		bad("version", "%q is not a semantic version (1.2.3, no leading v)", m.Version)
	}
	if m.MinHostVersion != "" && !semverPattern.MatchString(m.MinHostVersion) {
		bad("minHostVersion", "%q is not a semantic version (0.31.0, no leading v)", m.MinHostVersion)
	}
	if utf8.RuneCountInString(m.DisplayName) > MaxDisplayName {
		bad("displayName", "longer than %d characters", MaxDisplayName)
	}
	if utf8.RuneCountInString(m.Description) > MaxDescription {
		bad("description", "longer than %d characters", MaxDescription)
	}
	if m.Protocol != ProtocolVersion {
		bad("protocol", "must be %d, the version that the plugin is made for", ProtocolVersion)
	}
	if m.FrontendOnly() {
		m.validateFrontend(bad)
	} else if err := validateExec(m.Exec); err != nil {
		bad("exec", "%v", err)
	}
	if len(m.Commands) > MaxCommands {
		bad("commands", "more than %d", MaxCommands)
	}
	seen := map[string]bool{}
	for i, c := range m.Commands {
		f := fmt.Sprintf("commands[%d]", i)
		switch {
		case !validCommandName(c.Name):
			bad(f+".name", "%q: each part between the dots %s", c.Name, NameRule)
		case c.Name == "show" || strings.HasPrefix(c.Name, "show."):
			bad(f+".name", "%q is reserved for surfaces", c.Name)
		case seen[c.Name]:
			bad(f+".name", "%q declared twice", c.Name)
		}
		seen[c.Name] = true
		if c.Title == "" || utf8.RuneCountInString(c.Title) > MaxTitle {
			bad(f+".title", "required, at most %d characters", MaxTitle)
		}
		if c.TimeoutSeconds < 0 || c.TimeoutSeconds > MaxTimeoutSeconds {
			bad(f+".timeoutSeconds", "must be 0 (default %d) to %d", DefaultTimeout, MaxTimeoutSeconds)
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
	}
	if len(m.Surfaces) > MaxSurfaces {
		bad("surfaces", "more than %d", MaxSurfaces)
	}
	ids := map[string]bool{}
	for i, s := range m.Surfaces {
		f := fmt.Sprintf("surfaces[%d]", i)
		if !FrontendPath(s.Entry) || path.Ext(s.Entry) != ".html" {
			bad(f+".entry", "expected a package path such as ui/index.html")
		}
		if !ValidName(s.ID) {
			bad(f+".id", "%q %s", s.ID, NameRule)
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
			if role, ok := ViewRoleNamed(s.Provides); !ok {
				bad(f+".provides", "unknown view %q", s.Provides)
			} else if s.Scope != role.Scope || s.When != "" {
				bad(f+".provides", "%q needs scope %q and no when clause", s.Provides, role.Scope)
			}
		}
		// Only the app's File tabs have a file to give: a file surface has no tab of its own.
		if s.Scope == ScopeFile && s.Provides != ViewFile {
			bad(f+".scope", "file is the scope of a surface with provides %q", ViewFile)
		}
		if s.Scope != "" && !known(s.Scope) {
			bad(f+".scope", "unknown scope %q", s.Scope)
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
			if _, ok := c.MenuArg(menu); !ok {
				bad(f+".menus", "%q needs an arg with context %q, which takes the %s clicked", menu, menuContexts[menu], menuNoun[menu])
			}
		}
		seen[menu] = true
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
	case !ValidName(a.Name):
		return fmt.Errorf("name %q %s", a.Name, NameRule)
	case slices.Contains(ReservedArgNames, a.Name) || strings.HasPrefix(a.Name, reservedArgPrefix):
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
		if err := parseArgValue(t, a.Enum, a.Default); err != nil {
			return fmt.Errorf("default: %w", err)
		}
	}
	return nil
}

// parseArgValue checks a value of an arg of type t the way the host's command registry
// parses it (a default it cannot parse keeps every command of the plugin unregistered):
// a bool is true or false (strconv.ParseBool), an int a whole number that fits in an
// int, a path absolute or under ~/.
func parseArgValue(t ArgType, enum []string, v string) error {
	switch t {
	case ArgBool:
		if _, err := strconv.ParseBool(v); err != nil {
			return fmt.Errorf("want true or false, got %q", v)
		}
	case ArgInt:
		if _, err := strconv.Atoi(v); err != nil {
			return fmt.Errorf("want an integer, got %q", v)
		}
	case ArgEnum:
		if !slices.Contains(enum, v) {
			return fmt.Errorf("want one of %s, got %q", strings.Join(enum, ", "), v)
		}
	case ArgPath:
		if v != "~" && !strings.HasPrefix(v, "~/") && !strings.HasPrefix(v, "/") {
			return fmt.Errorf("want an absolute path or one under ~/, got %q", v)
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

// Supported is the manifest without the commands, surfaces and wakes that have a word this
// protocol does not have, such as a scope of a newer one: what the host can show of a plugin
// that was made for another protocol. Nothing else of it is checked.
func (m Manifest) Supported() Manifest {
	without := func(v any) bool { return !allKnown(reflect.ValueOf(v)) }
	m.Commands = slices.DeleteFunc(slices.Clone(m.Commands), func(c CommandSpec) bool { return without(c) })
	m.Surfaces = slices.DeleteFunc(slices.Clone(m.Surfaces), func(s SurfaceSpec) bool { return without(s) })
	m.Wakes = slices.DeleteFunc(slices.Clone(m.Wakes), func(w WakeSpec) bool { return without(w) })
	return m
}

// allKnown says whether every word of a closed set in v, a field of it or an item of a list in
// it, is one of that set's values or left out.
func allKnown(v reflect.Value) bool {
	switch v.Kind() {
	case reflect.Pointer:
		return v.IsNil() || allKnown(v.Elem())
	case reflect.Slice:
		for i := range v.Len() {
			if !allKnown(v.Index(i)) {
				return false
			}
		}
	case reflect.Struct:
		for i := range v.NumField() {
			if !allKnown(v.Field(i)) {
				return false
			}
		}
	case reflect.String:
		if words := pageapi.Values(v.Type()); words != nil && v.String() != "" {
			return slices.Contains(words, v.String())
		}
	}
	return true
}

// DisplayNameOr returns DisplayName, else Name.
func (m Manifest) DisplayNameOr() string {
	if m.DisplayName != "" {
		return m.DisplayName
	}
	return m.Name
}

// Timeout returns the command's invocation timeout in seconds (DefaultTimeout when 0).
func (c CommandSpec) Timeout() int {
	if c.TimeoutSeconds <= 0 {
		return DefaultTimeout
	}
	return min(c.TimeoutSeconds, MaxTimeoutSeconds)
}
