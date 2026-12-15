package pluginsdk

import (
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// ManifestFile is the manifest's file name inside a plugin's package directory.
const ManifestFile = "plugin.json"

// ProtocolVersion is the protocol major this SDK speaks.
const ProtocolVersion = 1

// UIVersion is the packaged-page contract. The original, unversioned
// component schema is UI 1. Executable RPC versions are independent.
const UIVersion = 2

// Manifest is plugin.json: what a plugin is and everything it contributes. The host
// reads it before it runs anything (consent, listing, commands that stay listed while
// the plugin is down); initialize may narrow it, never widen it.
type Manifest struct {
	// Name is the plugin's id and its directory's name: [a-z0-9][a-z0-9-]{0,63}. A
	// plugin with commands or surfaces needs a name that is also a command segment (a
	// letter first, no double or trailing hyphen): its commands are
	// plugin.<name>.<command>, its surfaces' plugin.<name>.show.<surface>.
	Name string `json:"name"`
	// DisplayName is shown in lists and as the commands' palette group (default Name).
	DisplayName string `json:"displayName,omitempty"`
	// Version is a strict semantic version without a leading v ("0.3.0", "1.0.0-rc.1").
	Version     string `json:"version"`
	Description string `json:"description,omitempty"`
	// Protocol is the protocol major the plugin speaks (ProtocolVersion).
	Protocol int `json:"protocol"`
	// UIVersion applies only to surfaces. Leave it out for backend-only plugins.
	UIVersion int `json:"uiVersion,omitempty"`
	// MinHostVersion is the oldest Code Foundry this version runs on: a strict semantic
	// version without a leading v ("0.31.0"). Empty: any. An older Code Foundry neither
	// installs nor updates to this version, and does not start it. A development build of
	// Code Foundry runs anything; a tip build counts as the release it is built towards.
	MinHostVersion string `json:"minHostVersion,omitempty"`
	// Exec is the argv the host starts. Exec[0] containing a slash is relative to the
	// package directory and must stay inside it; a bare name ("python3", "node") is
	// looked up on PATH. Omit for a frontend-only package (every surface has Entry).
	Exec []string `json:"exec,omitempty"`
	// Permissions is not needed (see the type).
	Permissions Permissions `json:"permissions,omitzero"`
	// Commands become plugin.<name>.<command> in the host's command registry: palette
	// entries and `code-foundry plugin <name> <command>` CLI verbs.
	Commands []CommandSpec `json:"commands,omitempty"`
	// Surfaces are the plugin's views (tabs in the window's panes, settings sections).
	Surfaces []SurfaceSpec `json:"surfaces,omitempty"`
	// Wakes are the events an agent's thread may subscribe to (wake.go): `code-foundry
	// thread subscribe --plugin <name>/<wake>`. The plugin fires them (Host.FireWake).
	Wakes []WakeSpec `json:"wakes,omitempty"`
}

// Permissions is what a manifest used to ask for. An installed plugin may use the whole
// host API, so nothing here grants or limits anything, and a new plugin leaves the object
// out. Any content is accepted. Three fields still tell the host to set something up:
// API, SessionEnv and [BackgroundActive] in Capabilities. A Code Foundry from before this
// change enforces every field, so a plugin that supports one keeps declaring them.
type Permissions struct {
	// Capabilities named groups of host operations. Only BackgroundActive still does
	// something.
	Capabilities []string `json:"capabilities,omitempty"`
	// Commands does nothing: every plugin may run any host command.
	Commands []string `json:"commands,omitempty"`
	// Events does nothing: every plugin may subscribe to any of EventSources.
	Events []string `json:"events,omitempty"`
	// ThreadStatus does nothing.
	ThreadStatus bool `json:"threadStatus,omitempty"`
	// SessionEnv makes a new Claude session wait a moment, while the plugin starts, for
	// its first SetEnvironment. A plugin that has set one before is waited for anyway.
	SessionEnv bool `json:"sessionEnv,omitempty"`
	// Secrets does nothing: every plugin has its own secrets.
	Secrets bool `json:"secrets,omitempty"`
	// Threads does nothing: every plugin may create and drive its own threads.
	Threads bool `json:"threads,omitempty"`
	// Terminals does nothing: every plugin may create its own terminals.
	Terminals bool `json:"terminals,omitempty"`
	// API starts the process with the daemon's endpoint and token in its environment.
	API bool `json:"api,omitempty"`
	// Notifications does nothing: every plugin may post them.
	Notifications bool `json:"notifications,omitempty"`
}

// BackgroundActive in Permissions.Capabilities keeps an open tab of a page-only plugin
// running while it is hidden, within the user's limits.
const BackgroundActive = "background.active"

// UnmarshalJSON reads the fields it understands and skips the rest, so no content of a
// published manifest's permissions can keep the plugin from loading.
func (p *Permissions) UnmarshalJSON(data []byte) error {
	*p = Permissions{}
	var raw map[string]json.RawMessage
	if json.Unmarshal(data, &raw) != nil {
		return nil
	}
	for name, dst := range map[string]*[]string{"capabilities": &p.Capabilities, "commands": &p.Commands, "events": &p.Events} {
		var items []any
		_ = json.Unmarshal(raw[name], &items)
		for _, item := range items {
			if v, ok := item.(string); ok {
				*dst = append(*dst, v)
			}
		}
	}
	for name, dst := range map[string]*bool{
		"threadStatus": &p.ThreadStatus, "sessionEnv": &p.SessionEnv, "secrets": &p.Secrets, "threads": &p.Threads,
		"terminals": &p.Terminals, "api": &p.API, "notifications": &p.Notifications,
	} {
		if json.Unmarshal(raw[name], dst) != nil {
			*dst = false
		}
	}
	return nil
}

// AllPermissions is every field set: what the host sends as PluginInfo.Granted, so that a
// plugin built when permissions were enforced finds everything allowed.
func AllPermissions() Permissions {
	return Permissions{
		Commands: []string{"**"}, Events: slices.Clone(EventSources), ThreadStatus: true, SessionEnv: true,
		Secrets: true, Threads: true, Terminals: true, API: true, Notifications: true,
	}
}

// Normalize returns p with its lists sorted and deduplicated, for a registry entry.
func (p Permissions) Normalize() Permissions {
	for _, list := range []*[]string{&p.Capabilities, &p.Commands, &p.Events} {
		*list = slices.Compact(slices.Sorted(slices.Values(*list)))
	}
	return p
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
}

// Arg types.
const (
	ArgString = "string"
	ArgBool   = "bool"
	ArgInt    = "int"
	ArgEnum   = "enum"
	ArgPath   = "path"
)

// Arg contexts: an arg with one defaults to the caller's active thread, project,
// worktree or terminal.
const (
	ArgContextThread   = "thread"
	ArgContextProject  = "project"
	ArgContextWorktree = "worktree"
	ArgContextTerminal = "terminal"
)

// ArgSpec declares one command argument. Values travel as strings.
type ArgSpec struct {
	// Name is kebab-case; it is also the CLI flag.
	Name        string   `json:"name"`
	Type        string   `json:"type,omitempty"` // ArgString (default), ArgBool, ArgInt, ArgEnum, ArgPath
	Description string   `json:"description,omitempty"`
	Required    bool     `json:"required,omitempty"`
	Enum        []string `json:"enum,omitempty"`
	Default     string   `json:"default,omitempty"`
	// Positional args also take bare words on the CLI, in declaration order.
	Positional bool `json:"positional,omitempty"`
	// Context is ArgContextThread, ArgContextProject, ArgContextWorktree or
	// ArgContextTerminal (string and path args only).
	Context string `json:"context,omitempty"`
}

// Surface scopes: what one instance of a surface is for.
const (
	ScopeGlobal   = "global"
	ScopeThread   = "thread"
	ScopeProject  = "project"
	ScopeWorktree = "worktree"
	ScopePR       = "pr"
	ScopeItem     = "item"
	ScopeFile     = "file"
)

// Surface placements.
const (
	PlacementPanel    = "panel"
	PlacementSettings = "settings"
)

// SurfaceSpec declares one surface (a view the host renders from the plugin's view model).
type SurfaceSpec struct {
	// Entry is the packaged HTML under ui/ for this panel. An executable
	// selects it by publishing a packaged page in its view.
	Entry string `json:"entry,omitempty"`
	ID    string `json:"id"`
	Title string `json:"title"`
	// PreferenceVersion is the schema of this surface's saved page preferences.
	// Increment it when a new version cannot read the previous format.
	PreferenceVersion uint32 `json:"preferenceVersion,omitempty"`
	// Icon is a lucide icon name (unknown names fall back).
	Icon      string   `json:"icon,omitempty"`
	Scope     string   `json:"scope,omitempty"`     // default ScopeThread
	Placement []string `json:"placement,omitempty"` // default [PlacementPanel]
	When      string   `json:"when,omitempty"`
	// Provides offers this surface in Settings as a default view (ViewRoles). The
	// user chooses an implementation. It grants no extra permissions.
	Provides string `json:"provides,omitempty"`
}

// Views which can be provided by an unconditional UI 2 panel.
const (
	ViewPullRequests    = "pull-requests"
	ViewPullRequest     = "pull-request"
	ViewFile            = "file"
	ViewDiff            = "diff"
	ViewPullRequestDiff = "pull-request-diff"
)

// EventSources are the sources a plugin may subscribe to.
var EventSources = []string{"project", "workspace", "threads", "thread", "gh", "gitops", "settings", "update", "action", "plugin"}

// ReservedNames are plugin names the host's own plugin.* verbs use.
var ReservedNames = []string{
	"list", "show", "install", "uninstall", "enable", "disable", "restart", "logs", "dev",
	"reload", "surface", "act", "secrets", "update", "env", "threads", "terminals", "browse", "wakes", "new",
	"removals",
}

// ReservedArgNames are CLI flags every command has; args may not use them.
var ReservedArgNames = []string{
	"json", "help", "h", "yes",
	"context-terminal", "context-thread", "context-project", "context-worktree", "context-workspace",
}

var (
	namePattern    = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	segmentPattern = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)
	cmdNamePattern = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)*$`)
	iconPattern    = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
	placeholderRE  = regexp.MustCompile(`\{([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\}`)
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
		return []string{"name", "displayName", "version", "description", "protocol", "uiVersion", "minHostVersion", "exec", "permissions", "commands", "surfaces", "wakes"}
	case CommandSpec:
		return []string{"name", "title", "description", "when", "confirm", "timeoutSeconds", "args"}
	case ArgSpec:
		return []string{"name", "type", "description", "required", "enum", "default", "positional", "context"}
	case SurfaceSpec:
		return []string{"entry", "id", "title", "preferenceVersion", "icon", "scope", "placement", "when", "provides"}
	case WakeSpec:
		return []string{"name", "title", "description", "args", "scope"}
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
	case !namePattern.MatchString(m.Name):
		bad("name", "%q must match %s", m.Name, namePattern)
	case slices.Contains(ReservedNames, m.Name):
		bad("name", "%q is reserved (a plugin.* verb)", m.Name)
	case (len(m.Commands) > 0 || len(m.Surfaces) > 0) && !segmentPattern.MatchString(m.Name):
		// Surfaces bring plugin.<name>.show.<surface> commands.
		bad("name", "%q cannot carry commands or surfaces: a command segment starts with a letter and has no double or trailing hyphen", m.Name)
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
	switch {
	case m.UIVersion < 0:
		bad("uiVersion", "must be a positive major version")
	case m.UIVersion > UIVersion:
		bad("uiVersion", "this plugin needs UI %d. Update Code Foundry (supports through UI %d)", m.UIVersion, UIVersion)
	}
	if m.Protocol < 1 {
		bad("protocol", "must be a protocol major (%d)", ProtocolVersion)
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
		case !cmdNamePattern.MatchString(c.Name):
			bad(f+".name", "%q must be dotted kebab-case segments", c.Name)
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
	}
	if len(m.Surfaces) > MaxSurfaces {
		bad("surfaces", "more than %d", MaxSurfaces)
	}
	ids := map[string]bool{}
	for i, s := range m.Surfaces {
		f := fmt.Sprintf("surfaces[%d]", i)
		if m.UIVersion == UIVersion || m.FrontendOnly() || s.Entry != "" {
			s.validateEntry(f, bad)
		}
		if !segmentPattern.MatchString(s.ID) {
			bad(f+".id", "%q must be kebab-case", s.ID)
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
			} else if m.UIVersion != UIVersion || s.Scope != role.Scope || s.When != "" || (len(s.Placement) > 0 && !slices.Contains(s.Placement, PlacementPanel)) {
				bad(f+".provides", "%q needs a UI %d panel with scope %q and no when clause", s.Provides, UIVersion, role.Scope)
			}
		}
		if s.Scope == ScopeItem && m.UIVersion != UIVersion {
			bad(f+".scope", "item requires UI 2")
		}
		// Only the app's File tabs have a file to give: a file surface has no tab of its own.
		if s.Scope == ScopeFile && s.Provides != ViewFile {
			bad(f+".scope", "file is the scope of a surface with provides %q", ViewFile)
		}
		if s.Scope != "" && !slices.Contains([]string{ScopeGlobal, ScopeThread, ScopeProject, ScopeWorktree, ScopePR, ScopeItem, ScopeFile}, s.Scope) {
			bad(f+".scope", "unknown scope %q", s.Scope)
		}
		for _, p := range s.Placement {
			if p != PlacementPanel && p != PlacementSettings {
				bad(f+".placement", "unknown placement %q", p)
			}
		}
	}
	validateWakes(m.Wakes, bad)
	return errors.Join(errs...)
}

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
	case !segmentPattern.MatchString(a.Name):
		return fmt.Errorf("name %q must be kebab-case", a.Name)
	case slices.Contains(ReservedArgNames, a.Name):
		return fmt.Errorf("name %q is reserved for a CLI flag", a.Name)
	case !slices.Contains([]string{ArgString, ArgBool, ArgInt, ArgEnum, ArgPath}, t):
		return fmt.Errorf("unknown type %q", a.Type)
	case t == ArgEnum && len(a.Enum) == 0:
		return errors.New("an enum arg needs values")
	case t != ArgEnum && len(a.Enum) > 0:
		return errors.New("enum values on a non-enum arg")
	case a.Required && a.Default != "":
		return errors.New("a required arg cannot have a default")
	case a.Context != "" && !slices.Contains([]string{ArgContextThread, ArgContextProject, ArgContextWorktree, ArgContextTerminal}, a.Context):
		return fmt.Errorf("unknown context %q", a.Context)
	case a.Context != "" && t != ArgString && t != ArgPath:
		return errors.New("a context arg must be a string or a path")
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
func parseArgValue(t string, enum []string, v string) error {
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
