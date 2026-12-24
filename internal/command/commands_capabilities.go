package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bridge"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// SettingsSchemaReader is SettingsService.GetSchema: daemon.capabilities counts the
// settings per group.
type SettingsSchemaReader interface {
	GetSchema(context.Context, *connect.Request[v1.GetSettingsSchemaRequest]) (*connect.Response[v1.GetSettingsSchemaResponse], error)
}

// PluginLister is PluginService.List: daemon.capabilities lists the installed plugins.
type PluginLister interface {
	List(context.Context, *connect.Request[v1.ListPluginsRequest]) (*connect.Response[v1.ListPluginsResponse], error)
}

// MemoryReader is the app memory's entries (*memory.Store).
type MemoryReader interface {
	Entries() ([]memory.Entry, error)
}

// SkillSnapshotter is the skill store's snapshot (*skill.Store): the skills and plugins
// installed from the marketplace.
type SkillSnapshotter interface {
	Snapshot() *skill.Snapshot
}

// ShippedSkill is one skill the daemon ships to every thread (internal/skills).
type ShippedSkill struct {
	Name    string `json:"name"`
	Purpose string `json:"purpose"`
	// Path is its SKILL.md.
	Path string `json:"path"`
}

// CapabilitiesDeps back daemon.capabilities: the registry it is registered in gives the
// commands, pages and panel surfaces; these give the rest. A nil field leaves its group
// empty.
type CapabilitiesDeps struct {
	Version  version.Info
	Settings SettingsSchemaReader
	Memory   MemoryReader
	Plugins  PluginLister
	Skills   SkillSnapshotter
	// Shipped lists the skills every thread gets (skills.Shipped).
	Shipped  func() []ShippedSkill
	Presence PresenceDeps
}

// capEnv is what a group reads.
type capEnv struct {
	r    *Registry
	d    CapabilitiesDeps
	uctx Context
}

// capGroup is one group of daemon.capabilities: its index line and its detail.
type capGroup struct {
	name, about string
	load        func(context.Context, capEnv) (capDetail, error)
}

// capDetail is a loaded group.
type capDetail struct {
	// Count is the index line's count; nil for a group without one.
	Count *int
	// Summary replaces the group's about in the index when set.
	Summary string
	// Text is --group's text.
	Text string
}

func count(n int) *int { return &n }

// capGroups are daemon.capabilities' groups, in index order. A group is an entry here.
var capGroups = []capGroup{
	{"build", "this build's version, commit and source", capBuild},
	{"commands", "commands: the CLI verbs, which most buttons and menu items run too", capCommands},
	{"pages", "main-pane pages and the verb that shows each", capPages},
	{"panel", "surfaces and the verb that opens each as a tab beside a thread", capPanel},
	{"rendering", "what the thread view renders: markdown, code, paths, images, PDFs, HTML, and the bridge pages call the app with", capRendering},
	{"skills", "skills every thread gets, and ones installed for Claude Code", capSkills},
	{"plugins", "installed plugins with their commands and surfaces", capPlugins},
	{"settings", "settings; values with code-foundry settings get --json", capSettings},
	{"memory", "remembered standing preferences (memory.* verbs)", capMemory},
	{"presence", "whether the user is looking at the app", capPresence},
}

// CapabilityGroups are daemon.capabilities' group names, in order.
func CapabilityGroups() []string {
	out := make([]string, len(capGroups))
	for i, g := range capGroups {
		out[i] = g.name
	}
	return out
}

// CapabilitiesIndex is daemon.capabilities' index: a line for each group.
type CapabilitiesIndex struct {
	Version string          `json:"version"`
	Groups  []CapabilityRow `json:"groups"`
}

// CapabilityRow is one group's index line. Count is omitted for a group without one
// (build, presence); Error is why the group could not be read.
type CapabilityRow struct {
	Name        string `json:"name"`
	Count       *int   `json:"count,omitempty"`
	Description string `json:"description"`
	Error       string `json:"error,omitempty"`
}

// RegisterCapabilities registers daemon.capabilities: what this app can do, as an index
// of groups and one group in detail, read from r and the stores at the call so it is
// never stale.
func RegisterCapabilities(r *Registry, d CapabilitiesDeps) error {
	r.mu.Lock()
	r.capDeps = &d
	r.mu.Unlock()
	return r.Register(Command{
		Name:      "daemon.capabilities",
		NoPalette: true,
		ReadOnly:  true,
		Title:     "Show Capabilities",
		Description: "List what Code Foundry can do, one line per group (build, commands, pages, panel, rendering, " +
			"skills, plugins, settings, memory, presence); --group <name> shows one group in detail.",
		Category:     "Daemon",
		NoKeybinding: true,
		JSON:         reflect.TypeFor[pageapi.Capabilities](),
		Args: []ArgSpec{
			{Name: "group", Type: Enum, Enum: CapabilityGroups(), CLIOnly: true, Description: "Show this group in detail (the text; --json is the same whatever the group)"},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			msg, err := capText(ctx, capEnv{r: r, d: d, uctx: uctx}, a.String("group"))
			if err != nil {
				return Result{}, err
			}
			caps, err := readOperation[pageapi.Capabilities](ctx, r, "daemon.capabilities", nil)
			if err != nil {
				return Result{}, err
			}
			return Result{Message: msg, JSON: caps}, nil
		},
	})
}

// capText is daemon.capabilities' text: group in detail, or the index for none.
func capText(ctx context.Context, env capEnv, group string) (string, error) {
	if group == "" {
		return capIndexText(capIndex(ctx, env), env.d.Version), nil
	}
	i := slices.IndexFunc(capGroups, func(g capGroup) bool { return g.name == group })
	if i < 0 {
		return "", fmt.Errorf("capabilities: no group %q", group)
	}
	det, err := capGroups[i].load(ctx, env)
	if err != nil {
		return "", fmt.Errorf("capabilities %s: %w", group, err)
	}
	return det.Text, nil
}

// Capabilities is daemon.capabilities' text without its --json: its index of groups (each
// group's line) and group's text, or the index's for "". ok is false when daemon.capabilities is
// not registered. cmd/mockgen reads it on a registry with no data.
func (r *Registry) Capabilities(ctx context.Context, group string) (idx CapabilitiesIndex, text string, ok bool, err error) {
	r.mu.RLock()
	d := r.capDeps
	r.mu.RUnlock()
	if d == nil {
		return CapabilitiesIndex{}, "", false, nil
	}
	env := capEnv{r: r, d: *d}
	text, err = capText(ctx, env, group)
	return capIndex(ctx, env), text, true, err
}

// capIndex loads every group for its index line. A group that fails says why on its
// line instead of failing the index.
func capIndex(ctx context.Context, env capEnv) CapabilitiesIndex {
	idx := CapabilitiesIndex{Version: env.d.Version.Version}
	for _, g := range capGroups {
		row := CapabilityRow{Name: g.name, Description: g.about}
		det, err := g.load(ctx, env)
		switch {
		case err != nil:
			row.Error = err.Error()
			row.Description += " (unavailable: " + row.Error + ")"
		default:
			row.Count = det.Count
			if det.Summary != "" {
				row.Description = det.Summary
			}
		}
		idx.Groups = append(idx.Groups, row)
	}
	return idx
}

// capIndexText is daemon.capabilities' text without --group: a line for each group.
func capIndexText(idx CapabilitiesIndex, v version.Info) string {
	var b strings.Builder
	head := "Code Foundry " + v.Version
	if c := v.ShortCommit(); c != "" {
		head += " (commit " + c + ")"
	}
	fmt.Fprintf(&b, "%s: what this app can do, by group.\n", head)
	for _, row := range idx.Groups {
		n := ""
		if row.Count != nil {
			n = fmt.Sprint(*row.Count)
		}
		fmt.Fprintf(&b, "%-10s %4s  %s\n", row.Name, n, row.Description)
	}
	b.WriteString("Details: code-foundry daemon.capabilities --group <name>. --json gives what the page read daemon.capabilities does.")
	return b.String()
}

func capBuild(_ context.Context, env capEnv) (capDetail, error) {
	v := env.d.Version
	src := v.Source()
	var b strings.Builder
	fmt.Fprintf(&b, "build: Code Foundry %s\n", v.Version)
	if v.Commit != "" {
		fmt.Fprintf(&b, "commit: %s\n", v.Commit)
	}
	if v.GoVersion != "" {
		fmt.Fprintf(&b, "go: %s\n", v.GoVersion)
	}
	fmt.Fprintf(&b, "source: %s\n", src.URL)
	_, caveat, _ := strings.Cut(v.Provenance(), src.URL)
	if caveat = strings.TrimSpace(caveat); caveat != "" {
		fmt.Fprintf(&b, "%s\n", caveat)
	}
	b.WriteString("Read the source at that ref for how something works inside (the code-foundry-help skill's reference/reading-the-source.md).")
	sum := v.Version + ", source " + src.URL
	return capDetail{Summary: sum, Text: b.String()}, nil
}

// CapabilityCommands is what --group commands' text is written from.
type CapabilityCommands struct {
	Count      int                  `json:"count"`
	Categories []CapabilityCategory `json:"categories"`
}

// CapabilityCategory is one command category.
type CapabilityCategory struct {
	Name     string          `json:"name"`
	Count    int             `json:"count"`
	Commands []CapabilityCmd `json:"commands"`
}

// CapabilityCmd is one command by name and title.
type CapabilityCmd struct {
	Name  string `json:"name"`
	Title string `json:"title"`
}

func capCommands(_ context.Context, env capEnv) (capDetail, error) {
	all := env.r.List(Context{}, true)
	js := CapabilityCommands{Count: len(all)}
	for _, c := range all { // sorted by category
		if n := len(js.Categories); n == 0 || js.Categories[n-1].Name != c.Category {
			js.Categories = append(js.Categories, CapabilityCategory{Name: c.Category})
		}
		cat := &js.Categories[len(js.Categories)-1]
		cat.Count++
		cat.Commands = append(cat.Commands, CapabilityCmd{Name: c.Name, Title: c.Title})
	}
	how := "`code-foundry commands` lists them with whether each is available here; `code-foundry help <command>` prints one's flags."
	var b strings.Builder
	fmt.Fprintf(&b, "commands: %d in %d categories. %s\n", js.Count, len(js.Categories), how)
	b.WriteString("Most buttons and menu items run one of these; some have none (Copy, Cite, clicking a path chip, the controls inside the Diff and Pull request tabs).\n")
	// One wrapped paragraph per category, so 180 commands fit in about a screen.
	for _, cat := range js.Categories {
		items := make([]string, len(cat.Commands))
		for i, c := range cat.Commands {
			items[i] = c.Name + " (" + c.Title + ")"
		}
		writeWrapped(&b, fmt.Sprintf("%s (%d): ", cat.Name, cat.Count), items, capWidth)
	}
	sum := fmt.Sprintf("commands in %d categories: the CLI verbs, which most buttons and menu items run too", len(js.Categories))
	return capDetail{Count: count(js.Count), Summary: sum, Text: strings.TrimSuffix(b.String(), "\n")}, nil
}

// capWidth is where --group commands wraps.
const capWidth = 110

// writeWrapped writes head and then items joined by ", ", wrapping at width with
// continuation lines indented two spaces, and a newline.
func writeWrapped(b *strings.Builder, head string, items []string, width int) {
	line, onLine := head, 0
	for i, it := range items {
		if i < len(items)-1 {
			it += ","
		}
		if onLine > 0 && len(line)+1+len(it) > width {
			b.WriteString(line + "\n")
			line, onLine = " ", 0
		}
		if onLine > 0 || line == " " {
			line += " "
		}
		line += it
		onLine++
	}
	b.WriteString(line + "\n")
}

// CapabilityView is a page or panel surface and the verb that shows it.
type CapabilityView struct {
	Name        string `json:"name"`
	Command     string `json:"command"`
	Description string `json:"description"`
}

// notPages are the view.<name> verbs that act on a window rather than show a page (back,
// forward).
var notPages = []string{ViewBack, ViewForward}

// openPages are the pages whose verb has its 1.0.0 name, <page>.open.
var openPages = []string{"usage.open"}

// pageCommands are the main-pane pages: the view.<name> verbs (one segment after view.)
// but those in notPages, and openPages.
func pageCommands(r *Registry) []CapabilityView {
	var out []CapabilityView
	for _, c := range r.List(Context{}, true) {
		name, ok := strings.CutPrefix(c.Name, "view.")
		if slices.Contains(openPages, c.Name) {
			name, ok = strings.TrimSuffix(c.Name, ".open"), true
		}
		if !ok || strings.Contains(name, ".") || slices.Contains(notPages, name) {
			continue
		}
		out = append(out, CapabilityView{Name: name, Command: c.Name, Description: c.Description})
	}
	return out
}

func capPages(_ context.Context, env capEnv) (capDetail, error) {
	pages := pageCommands(env.r)
	var b strings.Builder
	fmt.Fprintf(&b, "pages: %d. Each verb shows its page in every app window, moving every window away from what the user sees: "+
		"run one only when asked, and to show something prefer a view.open verb. From a thread no window shows, a page verb refuses unless "+
		"--focus (the user asked to be taken there).\n", len(pages))
	for _, p := range pages {
		fmt.Fprintf(&b, "  %-20s %s\n", p.Command, p.Description)
	}
	b.WriteString("Pages with no view verb, which the user reaches from the sidebar: Ember (the flame above New thread) " +
		"and Themes (theme.open opens it; also Settings, Appearance).\n")
	b.WriteString("Back and forward through what a window showed: view.back, view.forward.")
	return capDetail{Count: count(len(pages)), Text: b.String()}, nil
}

// panelItems is how the item verbs (commands_view_items.go) and replies open one file or
// pull request.
const panelItems = "file.open (--path, --line), diff.open (--path, --base, --head, --title, --note, --hide) and pr.open (--number, --repo: any repository's, in a tab of no thread when run outside one) open one item " +
	"(page.open (--path, --title) an .html page as your own, with its bridge and no card, artifact.open an artifact by its id) and refuse one that does not exist or has nothing to show. " +
	"file.open --edit (--line, --note) asks the user to edit the file, a new one included, for a secret or a file you cannot read: end your turn, a message says when it is saved. " +
	"A file path written in a reply (prose or inline code) also renders as " +
	"a chip the user clicks to open it in the File tab; .html files render there interactively (scripts on)."

// inlinePage is how a thread shows something in its own conversation (thread.visual.add,
// artifact.attach).
const inlinePage = "thread.visual.add --html - appends a fileless reply visual from stdin (see rendering). artifact.attach <path> (--title, --description, --icon) adds a card for a page (.html), a document (.md) or images to the conversation, and links the artifact to you. Write durable pages in $CODE_FOUNDRY_PAGES with /cf/v1/theme.css and " + bridge.Path + "."

// surfaceWhat is what a surface verb's description says the surface shows: what follows
// its lead ("Open the X surface beside a thread (from a thread: …): "), the
// first ": " outside parentheses; the whole description without one.
func surfaceWhat(desc string) string {
	depth := 0
	for i := 0; i+1 < len(desc); i++ {
		switch desc[i] {
		case '(':
			depth++
		case ')':
			depth = max(depth-1, 0)
		case ':':
			if depth == 0 && desc[i+1] == ' ' {
				return desc[i+2:]
			}
		}
	}
	return desc
}

// presenceRule is when a thread opens something in a tab beside it, and what
// app.status's window is for (the help skill's "Showing things in the app"): on the user's
// request, no presence check.
const presenceRule = "From a thread: when the user asks to see something, open it beside you (a \"show me\" is asking); " +
	"after something worth seeing on your own, open it too unless a remembered preference says not to, and say so in your reply " +
	"(no notification.post: the turn's end alerts). `code-foundry app.status --json` only tells you whether to mention that the window " +
	"is in the background. Pass --focus only when the user asks to be taken there."

// CapabilityPanel is what --group panel's text is written from.
type CapabilityPanel struct {
	Surfaces       []CapabilityView `json:"surfaces"`
	PluginSurfaces []CapabilityView `json:"plugin_surfaces"`
	// Items is how one file, diff or pull request opens (panelItems).
	Items string `json:"items"`
	// Inline is how a page shows in the conversation instead (inlinePage).
	Inline string `json:"inline"`
	Rule   string `json:"rule"`
}

// panelSurfaces are the things whose <thing>.open opens one of the app's own panel surfaces
// beside a thread. pr.open is not one: it opens an item (panelItems).
var panelSurfaces = map[string]bool{"artifact": true, "diff": true, "file": true, "mcp": true, "page": true}

// panelCommands are the app's own panel surfaces: the open verbs of panelSurfaces.
func panelCommands(r *Registry) []CapabilityView {
	out := []CapabilityView{}
	for _, c := range r.List(Context{}, true) {
		if of, ok := strings.CutSuffix(c.Name, ".open"); ok && panelSurfaces[of] {
			out = append(out, CapabilityView{Name: of, Command: c.Name, Description: surfaceWhat(c.Description)})
		}
	}
	return out
}

// Capabilities is what daemon.capabilities lists and no other public data does
// (internal/pageop): the commands, what they show, what the app draws, and the shipped skills.
type Capabilities struct {
	Commands  []Listed
	Pages     []CapabilityView
	Panels    []CapabilityView
	Rendering []Rendering
	Skills    []ShippedSkill
}

// CapabilitiesOf are those of the app with these commands and shipped skills.
func CapabilitiesOf(r *Registry, shipped func() []ShippedSkill) Capabilities {
	return Capabilities{
		Commands: r.List(Context{}, true), Pages: pageCommands(r), Panels: panelCommands(r), Rendering: Renderings, Skills: shipped(),
	}
}

func capPanel(ctx context.Context, env capEnv) (capDetail, error) {
	js := CapabilityPanel{Surfaces: panelCommands(env.r), PluginSurfaces: []CapabilityView{}, Items: panelItems, Inline: inlinePage, Rule: presenceRule}
	plugins, err := listPlugins(ctx, env.d.Plugins)
	if err != nil {
		return capDetail{}, err
	}
	for _, p := range plugins {
		for _, s := range p.GetSurfaces() {
			js.PluginSurfaces = append(js.PluginSurfaces, CapabilityView{Name: s.GetKind(), Command: s.GetShowCommand(),
				Description: s.GetTitle() + " (" + s.GetScope() + " scope, from the plugin " + p.GetName() + ")"})
		}
	}
	var b strings.Builder
	fmt.Fprintf(&b, "panel: %d surfaces. Each verb opens its surface as a tab beside a thread: --thread (default: "+
		"the thread you run in) names the thread; it never moves what the user sees unless --focus.\n", len(js.Surfaces))
	for _, s := range js.Surfaces {
		fmt.Fprintf(&b, "  %-24s %s\n", s.Command, s.Description)
	}
	b.WriteString(panelItems + "\n")
	b.WriteString(inlinePage + "\n")
	if len(js.PluginSurfaces) > 0 {
		b.WriteString("Plugin surfaces (a thread or pr surface opens as a tab beside the thread, as above; others in each window):\n")
		for _, s := range js.PluginSurfaces {
			fmt.Fprintf(&b, "  %-24s %s\n", s.Command, s.Description)
		}
	}
	b.WriteString(presenceRule)
	n := len(js.Surfaces) + len(js.PluginSurfaces)
	sum := ""
	if len(js.PluginSurfaces) > 0 {
		sum = fmt.Sprintf("surfaces (%d from plugins) and the verb that opens each as a tab beside a thread", len(js.PluginSurfaces))
	}
	return capDetail{Count: count(n), Summary: sum, Text: b.String()}, nil
}

func capRendering(context.Context, capEnv) (capDetail, error) {
	var b strings.Builder
	b.WriteString("rendering: what the user sees of your replies and files in the app.\n")
	for _, r := range Renderings {
		fmt.Fprintf(&b, "  %-13s %s\n", r.Name, r.What)
	}
	return capDetail{Count: count(len(Renderings)), Text: strings.TrimSuffix(b.String(), "\n")}, nil
}

// CapabilitySkills is what --group skills' text is written from.
type CapabilitySkills struct {
	Shipped   []ShippedSkill        `json:"shipped"`
	Installed []CapabilityInstalled `json:"installed"`
	// InstalledError is why the installed ones could not be listed.
	InstalledError string `json:"installed_error,omitempty"`
}

// CapabilityInstalled is a skill or Claude Code plugin from the marketplace (or a local
// skill in ~/.claude/skills).
type CapabilityInstalled struct {
	Kind     string `json:"kind"`
	Name     string `json:"name"`
	Registry string `json:"registry,omitempty"`
	Enabled  bool   `json:"enabled"`
	Local    bool   `json:"local,omitempty"`
	Purpose  string `json:"purpose,omitempty"`
}

func capSkills(_ context.Context, env capEnv) (capDetail, error) {
	js := CapabilitySkills{Shipped: []ShippedSkill{}, Installed: []CapabilityInstalled{}}
	if env.d.Shipped != nil {
		js.Shipped = append(js.Shipped, env.d.Shipped()...)
	}
	if env.d.Skills != nil {
		if snap := env.d.Skills.Snapshot(); snap != nil {
			for _, in := range snap.Installed {
				if in.Missing {
					continue
				}
				js.Installed = append(js.Installed, CapabilityInstalled{Kind: string(in.Kind), Name: in.Name, Registry: in.Registry,
					Enabled: in.Enabled, Local: in.Local, Purpose: firstClause(in.Description)})
			}
			js.InstalledError = snap.PluginsErr
		}
	}
	var b strings.Builder
	fmt.Fprintf(&b, "skills: %d every thread gets from Code Foundry (read the SKILL.md, or load it with the Skill tool):\n", len(js.Shipped))
	for _, s := range js.Shipped {
		fmt.Fprintf(&b, "  %-26s %s\n  %-26s %s\n", s.Name, s.Purpose, "", s.Path)
	}
	switch {
	case len(js.Installed) > 0:
		b.WriteString("Installed for Claude Code, from the marketplace or local in ~/.claude/skills (code-foundry skill.* verbs; Settings, Skills):\n")
		for _, in := range js.Installed {
			state := "enabled"
			if !in.Enabled {
				state = "disabled"
			}
			from := in.Registry
			if in.Local {
				from = "local"
			}
			fmt.Fprintf(&b, "  %s %s (%s, %s): %s\n", in.Kind, in.Name, from, state, in.Purpose)
		}
	default:
		b.WriteString("Installed for Claude Code: none (code-foundry skill search lists them; Settings, Skills).\n")
	}
	if js.InstalledError != "" {
		fmt.Fprintf(&b, "Installed plugins could not be listed: %s\n", js.InstalledError)
	}
	b.WriteString(skillsNotAll + "\n")
	sum := fmt.Sprintf("skills every thread gets, %d more installed for Claude Code", len(js.Installed))
	return capDetail{Count: count(len(js.Shipped)), Summary: sum, Text: strings.TrimSuffix(b.String(), "\n")}, nil
}

// skillsNotAll says what --group skills leaves out: it lists what Code Foundry ships and
// what the skill store knows, not what Claude Code loads for the thread.
const skillsNotAll = "This is not the thread's full skill list: the project's own skills (.claude/skills in its checkout) " +
	"and Claude Code's built-in ones are not here; the Skill tool lists what this thread has."

// firstClause is s up to its first ": " or ". ", for a one-line purpose.
func firstClause(s string) string {
	s = strings.TrimSpace(s)
	for _, sep := range []string{": ", ". "} {
		if i := strings.Index(s, sep); i >= 0 {
			s = s[:i]
		}
	}
	return strings.TrimSuffix(s, ".")
}

func listPlugins(ctx context.Context, l PluginLister) ([]*v1.Plugin, error) {
	if l == nil {
		return nil, nil
	}
	res, err := l.List(ctx, connect.NewRequest(&v1.ListPluginsRequest{}))
	if connect.CodeOf(err) == connect.CodeUnimplemented {
		return nil, nil // a daemon (or test) without the plugin store
	}
	if err != nil {
		return nil, fmt.Errorf("list plugins: %w", err)
	}
	return res.Msg.GetPlugins(), nil
}

// CapabilityPlugins is what --group plugins' text is written from.
type CapabilityPlugins struct {
	Plugins []CapabilityPlugin `json:"plugins"`
}

// CapabilityPlugin is one installed plugin.
type CapabilityPlugin struct {
	Name        string           `json:"name"`
	Version     string           `json:"version"`
	Enabled     bool             `json:"enabled"`
	State       string           `json:"state"`
	Description string           `json:"description,omitempty"`
	Commands    []CapabilityCmd  `json:"commands"`
	Surfaces    []CapabilityView `json:"surfaces"`
}

func capPlugins(ctx context.Context, env capEnv) (capDetail, error) {
	plugins, err := listPlugins(ctx, env.d.Plugins)
	if err != nil {
		return capDetail{}, err
	}
	js := CapabilityPlugins{Plugins: []CapabilityPlugin{}}
	var b strings.Builder
	fmt.Fprintf(&b, "plugins: %d installed. `code-foundry plugin list` shows their state, `plugin search` the registries' plugins; "+
		"building one is the code-foundry-plugin skill.\n", len(plugins))
	for _, p := range plugins {
		cp := CapabilityPlugin{Name: p.GetName(), Version: p.GetVersion(), Enabled: p.GetEnabled(),
			State: pluginState(p.GetState()), Description: p.GetDescription(), Commands: []CapabilityCmd{}, Surfaces: []CapabilityView{}}
		for _, c := range p.GetCommands() {
			cp.Commands = append(cp.Commands, CapabilityCmd{Name: c.GetName(), Title: c.GetTitle()})
		}
		for _, s := range p.GetSurfaces() {
			cp.Surfaces = append(cp.Surfaces, CapabilityView{Name: s.GetKind(), Command: s.GetShowCommand(), Description: s.GetTitle()})
		}
		js.Plugins = append(js.Plugins, cp)
		fmt.Fprintf(&b, "%s %s (%s): %s\n", cp.Name, cp.Version, cp.State, firstClause(cp.Description))
		var cmds, surfs []string
		for _, c := range cp.Commands {
			cmds = append(cmds, c.Name+" ("+c.Title+")")
		}
		for _, s := range cp.Surfaces {
			surfs = append(surfs, s.Description+" ("+s.Command+")")
		}
		if len(cmds) > 0 {
			fmt.Fprintf(&b, "  commands: %s\n", strings.Join(cmds, ", "))
		}
		if len(surfs) > 0 {
			fmt.Fprintf(&b, "  surfaces: %s\n", strings.Join(surfs, ", "))
		}
	}
	return capDetail{Count: count(len(plugins)), Text: strings.TrimSuffix(b.String(), "\n")}, nil
}

// CapabilitySettings is what --group settings' text is written from.
type CapabilitySettings struct {
	Count  int                    `json:"count"`
	Groups []CapabilitySettingSet `json:"groups"`
}

// CapabilitySettingSet is one settings group (a table of the file).
type CapabilitySettingSet struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	Count       int    `json:"count"`
}

func capSettings(ctx context.Context, env capEnv) (capDetail, error) {
	if env.d.Settings == nil {
		return capDetail{}, errors.New("no settings")
	}
	res, err := env.d.Settings.GetSchema(ctx, connect.NewRequest(&v1.GetSettingsSchemaRequest{}))
	if err != nil {
		return capDetail{}, fmt.Errorf("settings schema: %w", err)
	}
	fields := res.Msg.GetFields()
	js := CapabilitySettings{Count: len(fields), Groups: []CapabilitySettingSet{}}
	for _, g := range res.Msg.GetGroups() {
		n := 0
		for _, f := range fields {
			if f.GetGroup() == g.GetId() {
				n++
			}
		}
		js.Groups = append(js.Groups, CapabilitySettingSet{ID: g.GetId(), Title: g.GetTitle(), Description: g.GetDescription(), Count: n})
	}
	var b strings.Builder
	fmt.Fprintf(&b, "settings: %d in %d groups. `code-foundry settings get --json` gives their values with each one's "+
		"title, description, type and default; `settings set <key> <value>` changes one (the code-foundry-help skill's reference/settings.md "+
		"describes them all).\n", js.Count, len(js.Groups))
	for _, g := range js.Groups {
		fmt.Fprintf(&b, "  %-14s %3d  %s\n", g.ID, g.Count, cmp.Or(g.Description, g.Title))
	}
	sum := fmt.Sprintf("settings in %d groups; values with code-foundry settings get --json", len(js.Groups))
	return capDetail{Count: count(js.Count), Summary: sum, Text: strings.TrimSuffix(b.String(), "\n")}, nil
}

// CapabilityMemory is what --group memory's text is written from.
type CapabilityMemory struct {
	Count    int             `json:"count"`
	Commands []CapabilityCmd `json:"commands"`
}

func capMemory(_ context.Context, env capEnv) (capDetail, error) {
	js := CapabilityMemory{Commands: []CapabilityCmd{}}
	if env.d.Memory != nil {
		entries, err := env.d.Memory.Entries()
		if err != nil {
			return capDetail{}, fmt.Errorf("read the memory: %w", err)
		}
		js.Count = len(entries)
	}
	for _, c := range env.r.List(Context{}, true) {
		if strings.HasPrefix(c.Name, "memory.") {
			js.Commands = append(js.Commands, CapabilityCmd{Name: c.Name, Title: c.Title})
		}
	}
	var b strings.Builder
	fmt.Fprintf(&b, "memory: %d standing preferences remembered. New threads get them in their system prompt, threads "+
		"already open with their next message after a restart; when to save one is the code-foundry-help skill's \"Remembering preferences\".\n", js.Count)
	for _, c := range js.Commands {
		fmt.Fprintf(&b, "  %-14s %s\n", c.Name, c.Title)
	}
	return capDetail{Count: count(js.Count), Text: strings.TrimSuffix(b.String(), "\n")}, nil
}

func capPresence(_ context.Context, env capEnv) (capDetail, error) {
	p := env.d.Presence
	var st presence.State
	if p.Presence != nil {
		st = p.Presence()
	}
	res := PresenceResult{State: PresenceState(st.Kind.String()), Attended: st.Attended, ThreadID: env.uctx.ActiveThreadID}
	if p.Windows != nil {
		res.Windows = p.Windows()
	}
	if res.ThreadID != "" && p.Viewed != nil {
		res.Viewed = p.Viewed(res.ThreadID)
	}
	text := formatPresence(st, res)
	sum, _, _ := strings.Cut(strings.TrimPrefix(text, "presence: "), "\n")
	return capDetail{Summary: sum, Text: text + "\nThe window's part of `code-foundry app.status`."}, nil
}
