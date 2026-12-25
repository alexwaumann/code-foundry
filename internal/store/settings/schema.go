package settings

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/model"
	"github.com/alexwaumann/code-foundry/internal/settingvalue"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// Type is a field's value type. Values travel as strings; the type drives parsing, the
// TOML encoding, and the GUI's input widget. What a value is in the public contract, a
// number or a list say, internal/settingvalue has.
type Type int

const (
	// String is free text.
	String Type = iota + 1
	// Int is a base-10 integer within [Min, Max].
	Int
	// Bool is "true" or "false".
	Bool
	// Enum is one of Field.Enum. "" in Enum means "no preference".
	Enum
	// Path is a filesystem path, absolute after ~ expansion, or "".
	Path
	// Keybinding is a chord ("cmd+shift+n"), "none" to unbind, or "" for the default.
	Keybinding
	// List is texts, travelling as a JSON array (settingvalue.EncodeList): "" is the
	// default, as everywhere, and "[]" no items. Field.file is how the file has it.
	List
)

// Group is a table in the file. Where the settings page shows a field is its Page and
// Section, which need not follow the group.
type Group struct {
	ID          string
	Title       string
	Description string
}

// Page is one page (tab) of the settings page. Display only: pages and sections can
// change without touching the file.
type Page struct {
	ID          string
	Title       string
	Description string
	// Sections in display order.
	Sections []Section
}

// Section is a titled card of fields on a page. Title is empty for a page's single
// unnamed section.
type Section struct {
	ID          string
	Title       string
	Description string
}

// Field describes one setting. Key is "<group>.<name>"; in the file it is <name> under
// [<group>].
type Field struct {
	Key         string
	Title       string
	Description string
	Group       string
	// Page and Section say where the settings page shows the field (Page.ID,
	// Section.ID).
	Page, Section string
	Type          Type
	Enum          []string
	// EnumLabels, when set, names each Enum value for display (parallel to Enum).
	EnumLabels []string
	// EnumDescriptions, when set, says in a sentence what each Enum value does (parallel
	// to Enum): the dropdown, the row and the settings search show it. EnumExamples is a
	// sample value for each, "" for none.
	EnumDescriptions, EnumExamples []string
	// EnumReplaced maps values Enum no longer has to the one each reads as now (a model
	// field's retired models, model.Retired; an effort field's retired levels,
	// model.RetiredEfforts). Display and restore only: decode puts the replacement in a
	// settings file's value (replaceRetired).
	EnumReplaced map[string]string
	// Default is the string-encoded value used when the file does not set the key.
	Default string
	// Restart means the daemon reads the value only at start.
	Restart bool
	// Min and Max bound Int fields (inclusive).
	Min, Max    int
	Placeholder string
	// Unit is the suffix shown inside a number input ("s", "pt", "%", "tokens", "h"); the
	// settings file's comments spell it out (unitWords).
	Unit string
	// DependsOn is the key of a Bool field; while it is false the settings page and its
	// search show this field dimmed (indented when right under it). With DependsOnValue it
	// is an Enum field's.
	DependsOn string
	// DependsOnValue is the DependsOn value this field is used with: the settings page
	// shows it only then, and the search finds it dimmed otherwise.
	DependsOnValue string
	// Row groups fields of one section into a single row (model and effort); the
	// first field's description goes under the row.
	Row string
	// UserOnly marks a setting that controls what runs, where code comes from or how
	// the resident consults the user. Only the user may change it: settings.set and settings.reset
	// refuse a page, a plugin and a thread's CLI.
	UserOnly bool
	// Asks, for a setting that names a program that runs outside the sandbox or where plugins
	// come from, is what follows from a change: a sandboxed thread's change, or a page's, waits
	// for the user's yes, and the card says this (docs/PLUGIN-ACTIONS.md "What asks first").
	Asks string
	// Secret marks a password, a token or a key. What a page or a plugin can read says only
	// whether it is set (internal/pageop), and so has to a new place that shows settings.
	Secret bool

	// bind returns a pointer into s (*string, *int, *bool or *[]string) for static fields.
	bind func(s *Settings) any
	// check is extra validation run after parsing (e.g. an executable exists); checkList is a
	// List field's.
	check     func(v string) error
	checkList func(items []string) error
	// file is how the file writes a List field.
	file listText
	// unlisted, when set, explains an Enum value outside Enum in place of the generic
	// "want one of" (a theme of the other scheme).
	unlisted func(v string) error
	// themeScheme marks a theme slot (themeField): its Enum, labels, unlisted and
	// fallback come from the theme set the store knows (withThemes).
	themeScheme string
	// fallback, when set, is the value a rejected one shows instead of the default, and
	// the words that say so ("" when there is none): a gone user theme's from.
	fallback func(v string) (value, why string)
}

// Name is the key within its group's table.
func (f Field) Name() string { return strings.TrimPrefix(f.Key, f.Group+".") }

// KeybindingNone unbinds a command.
const KeybindingNone = "none"

// Group ids.
const (
	GroupThreads     = "threads"
	GroupModels      = "models"
	GroupGitHub      = "github"
	GroupProjects    = "projects"
	GroupFiles       = "files"
	GroupGitOps      = "gitops"
	GroupAppearance  = "appearance"
	GroupLayout      = "layout"
	GroupSidebar     = "sidebar"
	GroupNotify      = "notifications"
	GroupKeybindings = "keybindings"
	GroupUpdate      = "update"
	GroupPlugins     = "plugins"
	GroupEmber       = "ember"
	GroupDictation   = "dictation"
	GroupAdvanced    = "advanced"
)

// Page ids.
const (
	PageGeneral       = "general"
	PageAppearance    = "appearance"
	PageLayout        = "layout"
	PageNotifications = "notifications"
	PageDictation     = "dictation"
	PageSource        = "source"
	PageKeybindings   = "keybindings"
	PageEmber         = "ember"
	PageAdvanced      = "advanced"
	// PagePlugins is drawn by the GUI (Settings → Plugins: installed plugins and Browse)
	// around its one section of fields.
	PagePlugins = "plugins"
)

// Pages in display order. The keybindings page's sections are the command categories
// (see Store.Pages); here it has none. The GUI's own pages (Skills, Memory) follow
// Plugins, so Advanced stays last (SettingsGUIPages, the GUI's settingsPages).
var Pages = []Page{
	{ID: PageGeneral, Title: "General", Sections: []Section{
		{ID: "threads", Title: "Threads"},
		{ID: "textgen", Title: "Text generation", Description: "Models for small jobs like naming a thread."},
		{ID: "snooze", Title: "Snooze"},
		{ID: "until-event", Title: "Events in “Until event”", Description: "What a snooze menu's Until event offers, when the thread can wait on it. The rest stay under More events."},
		{ID: "files", Title: "Files", Description: "What Go to File, @ in the prompt and text search find."},
		{ID: "updates", Title: "Updates"},
	}},
	{ID: PageAppearance, Title: "Appearance", Description: "Applied live in every window.", Sections: []Section{
		{ID: "theme", Title: "Theme"},
		{ID: "window", Title: "Window"},
		{ID: "terminal", Title: "Terminal"},
	}},
	{ID: PageLayout, Title: "Layout", Description: "How threads open, what panes show beside them and what the sidebar lists.",
		Sections: []Section{{ID: "panes"}}},
	{ID: PageNotifications, Title: "Notifications",
		Description: "How the Dock tells you a thread needs you. macOS banners aren't available to this app.",
		Sections:    []Section{{ID: "alerts"}}},
	{ID: PageDictation, Title: "Dictation", Description: "Speak into any composer. Transcribed on this Mac with Whisper; audio never leaves it.",
		Sections: []Section{{ID: "dictation"}}},
	{ID: PageSource, Title: "Source control", Sections: []Section{
		{ID: "github", Title: "GitHub", Description: "Pull requests and checks, read with your gh login."},
		{ID: "projects", Title: "Projects", Description: "Fetching, branches and worktrees."},
	}},
	{ID: PageKeybindings, Title: "Keybindings",
		Description: `Change or remove a command's shortcut. App shortcuts like ⌘K, ⌘B and ⌘1–9 are reserved.`},
	{ID: PagePlugins, Title: "Plugins", Description: "Programs that add commands, panels and thread options to Code Foundry.",
		Sections: []Section{
			{ID: "background", Title: "Keep active while open", Description: "Plugins and trusted pages can receive updates in hidden tabs. Closing a tab stops its updates. Code Foundry can pause tabs when memory runs low."},
			{ID: "views", Title: "Default views", Description: "Choose which enabled plugin opens each view. Code Foundry uses its own view if the plugin is unavailable: the built-in, or the original where a view has none."},
			{ID: "registries", Title: "Registries", Description: "Where Browse all finds plugins to install."},
		}},
	{ID: PageEmber, Title: "Ember", Description: "A resident agent that plans work, runs worker threads and reports back in its own chat.", Sections: []Section{
		{ID: "experiment", Title: "Experiment"},
		{ID: "decisions", Title: "Decisions and updates", Description: "These preferences guide Ember from the next message or wake. You still decide on permissions, destructive actions and changes of scope. Save specific preferences like “Flag migration risks early” in Ember’s Memory."},
		{ID: "models", Title: "Models"},
		{ID: "sessions", Title: "Fresh sessions", Description: "When Ember starts a fresh session, seeded with its memory, task board and recent messages. Checked after each turn."},
	}},
	{ID: PageAdvanced, Title: "Advanced", Sections: []Section{
		{ID: "executables", Title: "Executables"},
		{ID: "threads", Title: "Threads"},
		{ID: "logging", Title: "Logging"},
	}},
}

// Groups are the file's tables, in file order. The settings page follows Pages.
var Groups = []Group{
	{GroupThreads, "Threads", "Defaults for new threads."},
	{GroupModels, "Models", "The models Code Foundry uses for its own jobs."},
	{GroupGitHub, "GitHub", "Pull requests and checks, read with your gh login."},
	{GroupProjects, "Projects", "Background fetching, fast-forwarding checkouts on the default branch, and new worktrees' branches: how they are named and whether they start from origin."},
	{GroupFiles, "Files", "What Go to File, @ in the prompt and text search find."},
	{GroupGitOps, "Git operations", "How worktrees are handed to other apps."},
	{GroupAppearance, "Appearance", "Scheme, themes, terminal font, density and backdrop. Applied live in every window."},
	{GroupNotify, "Notifications", "How the Dock tells you a thread needs you. macOS banners aren't available to this app."},
	{GroupLayout, "Layout", "How the window's panes follow the thread you focus."},
	{GroupSidebar, "Sidebar", "What the sidebar lists."},
	{GroupKeybindings, "Keybindings", `Override a command's chord, or "none" to unbind it. Reserved app chords (cmd+k, cmd+b, cmd+1..9, ...) cannot be bound.`},
	{GroupUpdate, "Updates", "Which releases the app checks for and offers to install."},
	{GroupDictation, "Dictation", "Voice dictation into the composers, transcribed on this Mac."},
	{GroupPlugins, "Plugins", "Where plugins are installed from."},
	{GroupEmber, "Ember", "The resident agent, its decisions and updates, models and fresh sessions."},
	{GroupAdvanced, "Advanced", "Executables and logging."},
}

// Keys of the static fields that have consumers in the daemon or GUI.
const (
	KeyDefaultModel              = "threads.default_model"
	KeyDefaultEffort             = "threads.default_effort"
	KeyDefaultWorktree           = "threads.default_worktree"
	KeyDefaultSnooze             = "threads.default_snooze"
	KeySnoozeEvents              = "threads.snooze_events"
	KeyAutoSaveAfter             = "threads.auto_save_after"
	KeyAutoArchiveAfter          = "threads.auto_archive_after"
	KeyAutoName                  = "threads.auto_name"
	KeyUtilityModel              = "models.utility"
	KeyCacheTTL                  = "threads.cache_ttl_seconds"
	KeyCloseGrace                = "threads.close_grace_seconds"
	KeyGhPollInterval            = "github.poll_interval_seconds"
	KeyDashboards                = "github.dashboards_enabled"
	KeyFetchInterval             = "projects.fetch_interval_seconds"
	KeyAutoPull                  = "projects.auto_pull"
	KeyBranchNaming              = "projects.branch_naming"
	KeyBranchPrefix              = "projects.branch_prefix"
	KeyBranchInstructions        = "projects.branch_instructions"
	KeyBaseFromOrigin            = "projects.base_from_origin"
	KeyEditorCommand             = "gitops.editor_command"
	KeyIncludeIgnored            = "files.include_ignored"
	KeyTheme                     = "appearance.theme"
	KeyThemeDark                 = "appearance.theme_dark"
	KeyThemeLight                = "appearance.theme_light"
	KeyFontFamily                = "appearance.font_family"
	KeyFontSize                  = "appearance.font_size"
	KeyScrollback                = "appearance.scrollback_lines"
	KeyZoom                      = "appearance.zoom"
	KeyDensity                   = "appearance.density"
	KeyThreadWidth               = "appearance.thread_width"
	KeyBackdrop                  = "appearance.backdrop"
	KeyBackdropFile              = "appearance.backdrop_file"
	KeySmartSwap                 = "layout.smart_swap"
	KeySmartPlacement            = "layout.smart_placement"
	KeyThreadInfo                = "layout.thread_info"
	KeyThreadsOpenAs             = "layout.threads_open_as"
	KeyNeedsScope                = "sidebar.needs_scope"
	KeyDockBadge                 = "notifications.dock_badge"
	KeyBounce                    = "notifications.bounce"
	KeySound                     = "notifications.sound"
	KeySoundVolume               = "notifications.sound_volume"
	KeyAlertCooldown             = "notifications.cooldown_seconds"
	KeyUpdateChannel             = "update.channel"
	KeyClaudePath                = "advanced.claude_path"
	KeyGhPath                    = "advanced.gh_path"
	KeyLogLevel                  = "advanced.log_level"
	KeyBackgroundTabs            = "plugins.background_tabs"
	KeyPausedBackground          = "plugins.paused_background"
	KeyPluginRegistries          = "plugins.registries"
	KeyEmberEnabled              = "ember.enabled"
	KeyEmberAutonomy             = "ember.autonomy"
	KeyEmberInterruptions        = "ember.interruptions"
	KeyDictationEnabled          = "dictation.enabled"
	KeyDictationAnywhere         = "dictation.anywhere"
	KeyDictationHoldKey          = "dictation.hold_key"
	KeyDictationHandsFree        = "dictation.hands_free"
	KeyDictationMicrophone       = "dictation.microphone"
	KeyDictationAvoidBluetooth   = "dictation.avoid_bluetooth"
	KeyDictationSounds           = "dictation.sounds"
	KeyDictationOtherAudio       = "dictation.other_audio"
	KeyDictationCleanUp          = "dictation.clean_up"
	KeyDictationSpokenSymbols    = "dictation.spoken_symbols"
	KeyDictationSpokenFormatting = "dictation.spoken_formatting"
	KeyDictationProjectNames     = "dictation.project_names"
	KeyDictationLearnCorrections = "dictation.learn_corrections"
	KeyEmberModel                = "ember.model"
	KeyEmberEffort               = "ember.effort"
	KeyEmberWorkerModels         = "ember.worker_models"
	KeyEmberWorkerEffort         = "ember.worker_effort"
	KeyEmberEpochTokens          = "ember.epoch_context_tokens"
	KeyEmberEpochHours           = "ember.epoch_max_hours"
	keybindingKeyPrefix          = GroupKeybindings + "."
	defaultScrollback            = 30000
	defaultCloseGrace            = 10
	defaultCacheTTL              = 3600
	defaultGhPollSeconds         = 60
	defaultFetchSeconds          = 120
	defaultSoundVolume           = 50
	defaultAlertCooldown         = 60
	defaultEmberEpochTokens      = 400000
	defaultEmberEpochHours       = 24
)

// Defaults of the lists.
var (
	// DefaultIncludeIgnored is files.include_ignored's: the ignored files people most often
	// want to open.
	DefaultIncludeIgnored = []string{".env*", "CLAUDE.local.md", ".claude/settings.local.json"}
	// DefaultSnoozeEvents is threads.snooze_events': checks finish, reviewed, merged.
	DefaultSnoozeEvents = []string{"checks-done", "review", "merged"}
	defaultFontFamily   = []string{"JetBrainsMono Nerd Font Mono", "JetBrains Mono", "SF Mono", "Menlo"}
)

// emberEfforts are ember.effort's levels.
var emberEfforts = []string{"low", "medium", "high"}

// checkModelList validates a list of model registry values (at least one, each listed
// once).
func checkModelList(ids []string) error {
	if len(ids) == 0 {
		return errors.New("want at least one model id")
	}
	for i, id := range ids {
		if !model.Known(id) {
			return fmt.Errorf("unknown model %q; want ids from %s", id, enumList(model.Values()))
		}
		if slices.Contains(ids[:i], id) {
			return fmt.Errorf("model %q is listed twice", id)
		}
	}
	return nil
}

// appearance.backdrop values: the bundled forest art, nothing, or the image named by
// appearance.backdrop_file.
const (
	BackdropForest = "forest"
	BackdropNone   = "none"
	BackdropCustom = "custom"
)

// sidebar.needs_scope values: the Needs you section lists the threads of every space, or of
// the current one.
const (
	NeedsScopeAll   = "all"
	NeedsScopeSpace = "space"
)

// layout.threads_open_as values (internal/layout modes.go): a thread opens as a tab beside the
// others, in place of the thread of its pane, or in place of the space's one thread pane.
const (
	ThreadsOpenAsTabs   = "tabs"
	ThreadsOpenAsPanes  = "panes"
	ThreadsOpenAsSingle = "single"
)

// threads.default_worktree values: a new worktree, or the project's main checkout.
const (
	WorktreeNew     = "new"
	WorktreeCurrent = "current"
)

// projects.branch_naming values (thread.BranchMode*).
const (
	BranchNamingPrefix   = "prefix"
	BranchNamingSemantic = "semantic"
	BranchNamingCustom   = "custom"
)

// BranchPrefixNone is the projects.branch_prefix value for no prefix: an empty value
// resets a setting to its default, so "no prefix" needs a word.
const BranchPrefixNone = "none"

// branchPrefixJunk matches what a branch prefix may not contain: anything but ASCII
// letters, digits, '-', '_', '.' and '/'.
var branchPrefixJunk = regexp.MustCompile(`[^A-Za-z0-9._/-]`)

// checkBranchPrefix validates projects.branch_prefix: BranchPrefixNone, or one or more
// components of letters, digits, '-', '_' and '.' (a slash between components).
func checkBranchPrefix(v string) error {
	p := strings.Trim(v, "/")
	switch {
	case v == BranchPrefixNone:
		return nil
	case p == "" || branchPrefixJunk.MatchString(p) || strings.HasPrefix(p, "-") || strings.HasPrefix(p, ".") ||
		strings.Contains(p, "..") || strings.Contains(p, "//") || strings.HasSuffix(p, ".lock") || strings.HasSuffix(p, "."):
		return fmt.Errorf("want letters, digits, -, _, . and / (or %s for no prefix), got %q", BranchPrefixNone, v)
	}
	return nil
}

// KeybindingKey is the settings key of the keybinding override of a command, or of one of its
// rows by its call ("pane.focus left").
func KeybindingKey(command string) string { return keybindingKeyPrefix + command }

// staticFields are every field except the per-command keybindings, in display order:
// by page and section as in Pages, then in order within a section.
var staticFields = slices.Concat([]Field{
	// General › Threads.
	{
		Key: KeyDefaultModel, Group: GroupThreads, Page: PageGeneral, Section: "threads", Row: "model", Type: Enum, Title: "Model",
		Description: "The default for new threads. Every model runs with the 1M context window.",
		Enum:        command.ThreadModels, EnumLabels: model.Labels(), EnumReplaced: model.Retired(), Default: model.Default,
		bind: func(s *Settings) any { return &s.Threads.DefaultModel },
	},
	{
		Key: KeyDefaultEffort, Group: GroupThreads, Page: PageGeneral, Section: "threads", Row: "model", Type: Enum, Title: "Reasoning",
		Description: "The default reasoning level for new threads.",
		Enum:        command.ThreadEfforts, EnumLabels: model.EffortLabels(command.ThreadEfforts), EnumReplaced: model.RetiredEfforts(), Default: "medium",
		bind: func(s *Settings) any { return &s.Threads.DefaultEffort },
	},
	{
		// Read by the GUI's composer: its "Work in" picker starts every draft from it (a
		// pick applies to that draft only). thread.new itself stays explicit
		// (--new-worktree or --worktree). The daemon reads it for a thread.move that gives
		// no placement (thread.Options.NewWorktreeDefault).
		Key: KeyDefaultWorktree, Group: GroupThreads, Page: PageGeneral, Section: "threads", Type: Enum, Title: "New threads work in",
		Description: "A fresh copy gives each thread its own folder and branch, so several can run at once. The project folder itself edits your files in place.",
		Enum:        []string{WorktreeNew, WorktreeCurrent},
		EnumLabels:  []string{"A fresh copy of the project", "The project folder itself"},
		Default:     WorktreeCurrent,
		bind:        func(s *Settings) any { return &s.Threads.DefaultWorktree },
	},
	{
		Key: KeyAutoName, Group: GroupThreads, Page: PageGeneral, Section: "threads", Type: Bool, Title: "Name threads automatically",
		Description: "Give each new thread a name based on its first message.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Threads.AutoName },
	},
	// General › Text generation.
	{
		Key: KeyUtilityModel, Group: GroupModels, Page: PageGeneral, Section: "textgen", Type: Enum, Title: "Utility model",
		Description: "The model for Code Foundry's own small jobs, like naming threads and branches. Always runs at low reasoning.",
		Enum:        command.ThreadModels, EnumLabels: model.Labels(), EnumReplaced: model.Retired(), Default: model.UtilityDefault,
		bind: func(s *Settings) any { return &s.Models.Utility },
	},
	// General › Snooze.
	{
		// thread.snooze's preset (cmd+shift+s, or no time), passed as its at arg's default
		// (daemon registryOverrides); the GUI's snooze menus mark it.
		Key: KeyDefaultSnooze, Group: GroupThreads, Page: PageGeneral, Section: "snooze", Type: Enum, Title: "Default snooze",
		Description: "Where Snooze to Default (⇧⌘S) puts the thread you're looking at. The snooze menus mark it.",
		Enum:        command.SnoozeDefaults,
		EnumLabels:  []string{"1 hour", "3 hours", "Tomorrow, 9:00 AM", "Next week, Monday 9:00 AM", "Save for later"},
		Default:     command.SnoozeDefaultFallback,
		bind:        func(s *Settings) any { return &s.Threads.DefaultSnooze },
	},
	{
		// Auto-tidy's first step (internal/daemon/auto_tidy.go): the clock is the thread's
		// last activity, which a look at it does not move.
		Key: KeyAutoSaveAfter, Group: GroupThreads, Page: PageGeneral, Section: "snooze", Type: Enum, Title: "Save idle threads for later",
		Description: "A thread with no activity for this long (no message to or from Claude) moves to Snoozed with no alarm. Pinned threads, and threads that are working or waiting on you, stay.",
		Enum:        AutoSaveAfterValues, EnumLabels: []string{"Off", "After 1 day", "After 3 days", "After 1 week", "After 2 weeks", "After 1 month"},
		Default: TidyOff,
		bind:    func(s *Settings) any { return &s.Threads.AutoSaveAfter },
	},
	{
		// Auto-tidy's second step: counted from when the thread was saved, by the user or the
		// first step.
		Key: KeyAutoArchiveAfter, Group: GroupThreads, Page: PageGeneral, Section: "snooze", Type: Enum, Title: "Archive saved threads",
		Description: "A thread that has sat in Snoozed with no alarm or event for this long is archived. Its work is kept.",
		Enum:        AutoArchiveAfterValues, EnumLabels: []string{"Off", "After 1 week", "After 2 weeks", "After 1 month", "After 3 months"},
		Default: TidyOff,
		bind:    func(s *Settings) any { return &s.Threads.AutoArchiveAfter },
	},
	// General › Events in “Until event”.
	{
		// The GUI's Until event submenu: the pull request events and plugin wake sources it
		// offers; the GUI draws the section as checkboxes.
		Key: KeySnoozeEvents, Group: GroupThreads, Page: PageGeneral, Section: "until-event", Type: List, Title: "Events in “Until event”",
		Description: "The events a snooze menu's Until event offers: pull request events (" + strings.Join(SnoozePullRequestEvents, ", ") +
			") and plugin wake sources as plugin:<plugin>/<source>.",
		Default: settingvalue.EncodeList(DefaultSnoozeEvents), Placeholder: strings.Join(DefaultSnoozeEvents, ", "),
		checkList: checkSnoozeEvents, file: listText{spaces: true, joiner: " ", none: true},
		bind: func(s *Settings) any { return &s.Threads.SnoozeEvents },
	},
	// General › Files.
	{
		Key: KeyIncludeIgnored, Group: GroupFiles, Page: PageGeneral, Section: "files", Type: List, Title: "Ignored files to include",
		Description: "Git-ignored files that Go to File, @ in the prompt and text search still find, in every project, as .gitignore-style patterns. " +
			"A pattern without a slash matches a name at any depth (.env*), one with a slash a path from the project's folder (docs/scratch/), " +
			"and a trailing slash only folders. A name never reaches inside an ignored folder that does not match itself, so .env* skips node_modules. " +
			"A project can add its own patterns.",
		Default: settingvalue.EncodeList(DefaultIncludeIgnored), Placeholder: ".env*, docs/scratch/",
		checkList: fsx.CheckIncludeSetting, file: listText{joiner: ", ", none: true},
		bind: func(s *Settings) any { return &s.Files.IncludeIgnored },
	},
	// General › Updates.
	{
		Key: KeyUpdateChannel, Group: GroupUpdate, Page: PageGeneral, Section: "updates", Type: Enum, Title: "Channel",
		Description: "Stable gets releases chosen by hand. Tip gets every build of main. Switching never installs an older version.",
		Enum:        []string{ChannelStable, ChannelTip}, EnumLabels: []string{"Stable", "Tip"}, Default: ChannelStable, UserOnly: true,
		bind: func(s *Settings) any { return &s.Update.Channel },
	},
	// Appearance › Theme.
	{
		// The key predates the theme slots: it is the scheme, and the slots below say which
		// theme each scheme uses.
		Key: KeyTheme, Group: GroupAppearance, Page: PageAppearance, Section: "theme", Type: Enum, Title: "Scheme",
		Description: "Dark or light. System follows the macOS appearance.",
		Enum:        []string{"system", "dark", "light"}, EnumLabels: []string{"System", "Dark", "Light"}, Default: "system",
		bind: func(s *Settings) any { return &s.Appearance.Theme },
	},
	themeField(KeyThemeDark, theme.SchemeDark, "Dark theme", "Colors used when the scheme is dark.",
		func(s *Settings) any { return &s.Appearance.ThemeDark }),
	themeField(KeyThemeLight, theme.SchemeLight, "Light theme", "Colors used when the scheme is light.",
		func(s *Settings) any { return &s.Appearance.ThemeLight }),
	// Appearance › Window.
	{
		Key: KeyZoom, Group: GroupAppearance, Page: PageAppearance, Section: "window", Unit: "%", Type: Int, Title: "Zoom",
		Description: "Scale of the whole window. ⌘=, ⌘- and ⌘0 change it too.",
		Default:     "100", Min: 90, Max: 200,
		bind: func(s *Settings) any { return &s.Appearance.Zoom },
	},
	{
		Key: KeyDensity, Group: GroupAppearance, Page: PageAppearance, Section: "window", Type: Enum, Title: "Density",
		Description: "Spacing in the sidebar and lists.",
		Enum:        []string{"compact", "comfortable"}, EnumLabels: []string{"Compact", "Comfortable"}, Default: "comfortable",
		bind: func(s *Settings) any { return &s.Appearance.Density },
	},
	{
		Key: KeyThreadWidth, Group: GroupAppearance, Page: PageAppearance, Section: "window", Type: Enum, Title: "Thread width",
		Description: "Width of the conversation column.",
		Enum:        []string{"compact", "comfortable", "full"}, EnumLabels: []string{"Compact", "Comfortable", "Full"}, Default: "comfortable",
		bind: func(s *Settings) any { return &s.Appearance.ThreadWidth },
	},
	{
		Key: KeyBackdrop, Group: GroupAppearance, Page: PageAppearance, Section: "window", Type: Enum, Title: "Backdrop",
		Description: "Faint artwork behind the new-thread composer.",
		Enum:        []string{BackdropForest, BackdropNone, BackdropCustom}, EnumLabels: []string{"Forest", "None", "Custom"}, Default: BackdropForest,
		bind: func(s *Settings) any { return &s.Appearance.Backdrop },
	},
	{
		// Owned by the backdrop row's editor in the GUI (its gallery), which leaves this
		// row out; the backdrop store sets it on import and clears it on removal.
		Key: KeyBackdropFile, Group: GroupAppearance, Page: PageAppearance, Section: "window", Type: String, Title: "Backdrop image",
		Description: "The file the Custom backdrop shows, from the backdrops folder of the Code Foundry home. Add and remove images on the settings page.",
		check:       checkBackdropFile,
		bind:        func(s *Settings) any { return &s.Appearance.BackdropFile },
	},
	// Appearance › Terminal.
	{
		// The GUI bundles JetBrainsMono Nerd Font Mono (gui/frontend/public/fonts). Its own
		// stack, used when this is empty, is DEFAULT_TERMINAL_FONT_FAMILY in src/terminal/fonts.ts.
		Key: KeyFontFamily, Group: GroupAppearance, Page: PageAppearance, Section: "terminal", Type: List, Title: "Font family",
		Description: "Fonts to try, separated by commas; the first one installed is used. JetBrainsMono Nerd Font Mono ships with the app, and Menlo is always the last fallback.",
		Default:     settingvalue.EncodeList(defaultFontFamily), Placeholder: strings.Join(defaultFontFamily, ", "),
		checkList: checkFonts, file: listText{joiner: ", "},
		bind: func(s *Settings) any { return &s.Appearance.FontFamily },
	},
	{
		Key: KeyFontSize, Group: GroupAppearance, Page: PageAppearance, Section: "terminal", Unit: "pt", Type: Int, Title: "Font size",
		Description: "Size of terminal text, before zoom.",
		Default:     "13", Min: 9, Max: 28,
		bind: func(s *Settings) any { return &s.Appearance.FontSize },
	},
	{
		Key: KeyScrollback, Group: GroupAppearance, Page: PageAppearance, Section: "terminal", Type: Int, Title: "Scrollback rows",
		Description: "Rows of history each terminal keeps. A long line takes several, more when the terminal is narrow.",
		Default:     strconv.Itoa(defaultScrollback), Min: 1000, Max: 100000, Restart: true,
		bind: func(s *Settings) any { return &s.Appearance.ScrollbackLines },
	},
	// Layout.
	{
		// The GUI's row shows this description, not the picked option's (gui/frontend keyEditors),
		// and asks before a switch that closes tabs (settings.set asks it).
		Key: KeyThreadsOpenAs, Group: GroupLayout, Page: PageLayout, Section: "panes", Type: Enum, Title: "Threads open as",
		Description: "With Panes or Single, linked panes always follow the focused thread (smart swap is on).",
		Enum:        []string{ThreadsOpenAsTabs, ThreadsOpenAsPanes, ThreadsOpenAsSingle}, EnumLabels: []string{"Tabs", "Panes", "Single"},
		EnumDescriptions: []string{
			"Each thread you open adds a tab. You close tabs yourself.",
			"A thread pane shows one thread. Opening another thread swaps it in, and the diff, files and terminals beside it switch with it. " +
				"Split when you want two threads side by side.",
			"As Panes, with one thread pane per space. Every thread opens there.",
		},
		EnumExamples: []string{"", "", ""},
		// Tabs until 2026-11-19: a home from before keeps it (defaultchange.go).
		Default: ThreadsOpenAsPanes,
		bind:    func(s *Settings) any { return &s.Layout.ThreadsOpenAs },
	},
	{
		Key: KeySmartSwap, Group: GroupLayout, Page: PageLayout, Section: "panes", Type: Bool, Title: "Smart swap",
		Description: "When a thread's tab gains focus, panes showing another thread's diff, pull request or terminal switch to this thread's, if it is already open there. Nothing opens or closes.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Layout.SmartSwap },
	},
	{
		Key: KeySmartPlacement, Group: GroupLayout, Page: PageLayout, Section: "panes", Type: Bool, Title: "Smart placement",
		Description: "A thread opens in the focused pane if it already shows a thread, otherwise in the nearest pane that does. Other tabs open in a pane that already shows their kind (a terminal only with its own thread's terminals). Choosing a pane yourself still wins.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Layout.SmartPlacement },
	},
	{
		Key: KeyThreadInfo, Group: GroupLayout, Page: PageLayout, Section: "panes", Type: Bool, Title: "Thread info by default",
		Description: "Show the thread info card beside the conversation when the pane is wide enough. The header's button and ⇧⌘I show or hide it for one thread, and that thread keeps its choice.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Layout.ThreadInfo },
	},
	{
		Key: KeyNeedsScope, Group: GroupSidebar, Page: PageLayout, Section: "panes", Type: Enum, Title: "Needs you lists",
		Description: "Which threads the sidebar's Needs you section lists: those of every space, or only the current space's. Its header's button switches it too.",
		Enum:        []string{NeedsScopeAll, NeedsScopeSpace}, EnumLabels: []string{"All spaces", "This space"}, Default: NeedsScopeAll,
		bind: func(s *Settings) any { return &s.Sidebar.NeedsScope },
	},
	// Notifications.
	{
		Key: KeyDockBadge, Group: GroupNotify, Page: PageNotifications, Section: "alerts", Type: Bool, Title: "Dock badge",
		Description: "Count the threads that need you on the Dock icon.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Notifications.DockBadge },
	},
	{
		Key: KeyBounce, Group: GroupNotify, Page: PageNotifications, Section: "alerts", Type: Bool, Title: "Bounce the Dock icon",
		Description: "Bounce once when a thread needs you and Code Foundry is in the background.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Notifications.Bounce },
	},
	{
		Key: KeySound, Group: GroupNotify, Page: PageNotifications, Section: "alerts", Type: Bool, Title: "Alert sound",
		Description: "Play a short sound when a thread needs you and Code Foundry is in the background.",
		Default:     "false",
		bind:        func(s *Settings) any { return &s.Notifications.Sound },
	},
	{
		Key: KeySoundVolume, Group: GroupNotify, Page: PageNotifications, Section: "alerts", DependsOn: KeySound, Unit: "%", Type: Int, Title: "Alert volume",
		Description: "Volume of the alert sound, relative to the Mac's output volume.",
		Default:     strconv.Itoa(defaultSoundVolume), Min: 0, Max: 100,
		bind: func(s *Settings) any { return &s.Notifications.SoundVolume },
	},
	{
		Key: KeyAlertCooldown, Group: GroupNotify, Page: PageNotifications, Section: "alerts", Unit: "s", Type: Int, Title: "Alert cooldown",
		Description: "Shortest gap between bounces and sounds. The badge always updates. 0 alerts every time.",
		Default:     strconv.Itoa(defaultAlertCooldown), Min: 0, Max: 3600,
		bind: func(s *Settings) any { return &s.Notifications.CooldownSeconds },
	},
	// Dictation. The rest of the page is the dictation store's state
	// (DictationService.Watch): the model, its download, this Mac.
	{
		Key: KeyDictationEnabled, Group: GroupDictation, Page: PageDictation, Section: "dictation", Type: Bool, Title: "Dictation",
		Description: "Adds a microphone button to every composer.",
		Default:     "false",
		bind:        func(s *Settings) any { return &s.Dictation.Enabled },
	},
	{
		Key: KeyDictationAnywhere, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Bool, Title: "Dictate anywhere",
		Description: "The hold key works in every app and the text is pasted where you're typing. Code Foundry stays in the menu bar when you close its window. Off, the key works only while Code Foundry is in front.",
		Default:     "false",
		bind:        func(s *Settings) any { return &s.Dictation.Anywhere },
	},
	{
		Key: KeyDictationHoldKey, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Enum, Title: "Hold key",
		Description: "Hold to dictate and release to finish, or double-tap to dictate hands-free and tap once more to finish. Escape discards. Both means either Option key works.",
		Enum:        []string{HoldKeyLeft, HoldKeyRight, HoldKeyBoth},
		EnumLabels:  []string{"Left ⌥", "Right ⌥", "Both ⌥"},
		Default:     HoldKeyBoth,
		bind:        func(s *Settings) any { return &s.Dictation.HoldKey },
	},
	{
		Key: KeyDictationMicrophone, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: String, Title: "Microphone",
		Description: "Follows the input chosen in System Settings.",
		Default:     "",
		bind:        func(s *Settings) any { return &s.Dictation.Microphone },
	},
	{
		Key: KeyDictationSounds, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Bool, Title: "Sounds",
		Description: "Plays a sound as dictation starts and stops, at the alert volume.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Dictation.Sounds },
	},
	{
		Key: KeyDictationOtherAudio, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Enum, Title: "Other audio",
		Description: "What happens to other audio from this Mac while you dictate.",
		Enum:        []string{OtherAudioDoNothing, OtherAudioLower},
		EnumLabels:  []string{"Leave as is", "Lower volume"},
		Default:     OtherAudioDoNothing,
		bind:        func(s *Settings) any { return &s.Dictation.OtherAudio },
	},
	{
		Key: KeyDictationCleanUp, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Bool, Title: "Clean up what you say",
		Description: "Leaves out “um”, repeated words and what you take back (“Tuesday, no wait, Wednesday”), and writes e-mail addresses, links and spoken code as such: “dash dash dry dash run” is --dry-run.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Dictation.CleanUp },
	},
	// The word list stands above it: the dictation store's, not a setting.
	{
		Key: KeyDictationLearnCorrections, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Bool, Title: "Learn from corrections",
		Description: "When you fix a word it got wrong in a Code Foundry composer and send, remember the spelling.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Dictation.LearnCorrections },
	},
	{
		Key: KeyDictationProjectNames, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Bool, Title: "Use project names",
		Description: "Expects the names in the branches, files and thread titles of the project you’re in.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Dictation.ProjectNames },
	},
	// Behind the section's Advanced disclosure (the GUI's advancedFields.ts).
	{
		Key: KeyDictationHandsFree, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Bool, Title: "Double-tap for hands-free",
		Description: "Off, only holding the key dictates. Turn it off if another app uses a double tap of Option.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Dictation.HandsFree },
	},
	{
		Key: KeyDictationAvoidBluetooth, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Bool, Title: "Avoid Bluetooth microphones",
		Description: "When the system default is Bluetooth, use the Mac’s microphone, so headphones stay out of low-quality call audio.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Dictation.AvoidBluetooth },
	},
	{
		Key: KeyDictationSpokenSymbols, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Bool, Title: "Spoken symbols",
		Description: "Words like “underscore”, “hashtag” and “comma” become the symbol: “my underscore variable” is my_variable.",
		Default:     "false",
		bind:        func(s *Settings) any { return &s.Dictation.SpokenSymbols },
	},
	{
		Key: KeyDictationSpokenFormatting, Group: GroupDictation, Page: PageDictation, Section: "dictation", DependsOn: KeyDictationEnabled, Type: Bool, Title: "Spoken formatting",
		Description: "“New line”, “new paragraph”, “question mark”, “exclamation mark”, “open quote” and “close quote” become the line break or the mark.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.Dictation.SpokenFormatting },
	},
	// Source control › GitHub.
	{
		Key: KeyDashboards, Group: GroupGitHub, Page: PageSource, Section: "github", Type: Bool, Title: "Pull request dashboards",
		Description: "Keep the Pull Requests page up to date with the pull requests you wrote, reviewed or are asked to review. Off still checks default-branch CI and watched branches.",
		Default:     "true",
		bind:        func(s *Settings) any { return &s.GitHub.DashboardsEnabled },
	},
	{
		Key: KeyGhPollInterval, Group: GroupGitHub, Page: PageSource, Section: "github", Unit: "s", Type: Int, Title: "Poll interval",
		Description: "How often GitHub is checked for changes while the window is visible. A hidden window checks every 5 minutes and a closed app every 15, or at this interval if longer.",
		Default:     strconv.Itoa(defaultGhPollSeconds), Min: 15, Max: 3600,
		bind: func(s *Settings) any { return &s.GitHub.PollIntervalSeconds },
	},
	// Source control › Projects.
	{
		Key: KeyFetchInterval, Group: GroupProjects, Page: PageSource, Section: "projects", Unit: "s", Type: Int, Title: "Fetch interval",
		Description: "How often projects with an active thread fetch from origin. Idle projects fetch every 15 minutes, or at this interval if longer. 0 turns background fetching off.",
		Default:     strconv.Itoa(defaultFetchSeconds), Min: 0, Max: 86400, Restart: true,
		bind: func(s *Settings) any { return &s.Projects.FetchIntervalSeconds },
	},
	{
		Key: KeyAutoPull, Group: GroupProjects, Page: PageSource, Section: "projects", Type: Bool, Title: "Pull the default branch automatically",
		Description: "After each fetch, fast-forward checkouts that sit on the default branch and are only behind it. " +
			"A checkout with staged or modified files, a rebase or merge in progress, a working thread or a running action is left alone. Needs background fetching.",
		Default: "true",
		bind:    func(s *Settings) any { return &s.Projects.AutoPull },
	},
	{
		// Read by the thread store at every new worktree or workspace
		// (internal/store/thread/branchname.go), live.
		Key: KeyBranchNaming, Group: GroupProjects, Page: PageSource, Section: "projects", Type: Enum, Title: "Branch names",
		Description: "How a new worktree's branch is named.",
		Enum:        []string{BranchNamingSemantic, BranchNamingPrefix, BranchNamingCustom},
		EnumLabels:  []string{"Semantic", "Prefix", "Custom instructions"},
		EnumDescriptions: []string{
			"The model picks a type like feat or fix, then a short slug.",
			"Your own word first, then a short slug from the model.",
			"You tell the model how to write the whole name.",
		},
		EnumExamples: []string{"feat/add-filter", "cf/add-filter", ""},
		Default:      BranchNamingSemantic,
		bind:         func(s *Settings) any { return &s.Projects.BranchNaming },
	},
	{
		Key: KeyBranchPrefix, Group: GroupProjects, Page: PageSource, Section: "projects", Type: String, Title: "Branch prefix",
		Description: "The part before the slash. " + BranchPrefixNone + " gives a bare slug.",
		DependsOn:   KeyBranchNaming, DependsOnValue: BranchNamingPrefix,
		Default: "cf", Placeholder: "cf", check: checkBranchPrefix,
		bind: func(s *Settings) any { return &s.Projects.BranchPrefix },
	},
	{
		Key: KeyBranchInstructions, Group: GroupProjects, Page: PageSource, Section: "projects", Type: String, Title: "Branch instructions",
		Description: "Your custom instructions to the utility model. Spaces become dashes; a name git refuses falls back to cf/<thread id>.",
		DependsOn:   KeyBranchNaming, DependsOnValue: BranchNamingCustom,
		Placeholder: "ab/<slug of 2 to 4 words>",
		bind:        func(s *Settings) any { return &s.Projects.BranchInstructions },
	},
	{
		// Read at every new worktree (project.CreateWorktreeOptions.BaseFromOrigin), live.
		Key: KeyBaseFromOrigin, Group: GroupProjects, Page: PageSource, Section: "projects", Type: Bool, Title: "Branch from origin unless local is ahead",
		Description: "Start a new worktree's branch from origin's copy of its base branch, fetched first, unless the local branch is ahead or has diverged. " +
			"Off always starts from the local branch without fetching. A remote branch, tag or commit given as the base is always used as is.",
		Default: "true",
		bind:    func(s *Settings) any { return &s.Projects.BaseFromOrigin },
	},
	{
		Key: KeyEditorCommand, Group: GroupGitOps, Page: PageSource, Section: "projects", Type: String, Title: "Editor command",
		Description: "Command for Open in Editor, e.g. \"code\" or \"open -a Zed\". {path} stands for the worktree path; without it the path is appended. Empty picks an editor automatically.",
		Placeholder: "auto-detect", Asks: "Open in Editor runs it, outside the sandbox.",
		bind: func(s *Settings) any { return &s.GitOps.EditorCommand },
	},
	// Plugins › Default views.
}, viewFields(), []Field{
	{
		Key: KeyBackgroundTabs, Group: GroupPlugins, Page: PagePlugins, Section: "background", Type: Int, Title: "Background tab limit",
		Description: "Shared across all spaces. Set to 0 to pause extended background updates.",
		Default:     "3", UserOnly: true, Min: 0, Max: 5,
		bind: func(s *Settings) any { return &s.Plugins.BackgroundTabs },
	},
	{
		Key: KeyPausedBackground, Group: GroupPlugins, Page: PagePlugins, Section: "background", Type: List, Title: "Paused plugins",
		Description: "Plugins excluded from background updates.",
		Default:     settingvalue.EncodeList(nil), UserOnly: true, checkList: checkPausedBackground, file: listText{joiner: ", "},
		bind: func(s *Settings) any { return &s.Plugins.PausedBackground },
	},
	// Plugins › Registries.
	{
		Key: KeyPluginRegistries, Group: GroupPlugins, Page: PagePlugins, Section: "registries", Type: List, Title: "Plugin registries",
		Description: "Where Browse all and installs look for plugins, in order; the first registry listing a name wins. Each is a GitHub repository URL (private ones work through your gh login) or an https URL of an index.json, separated by commas. With no registries, Browse all still lists built-in plugins. You can also install a release or link a folder.",
		Default:     settingvalue.EncodeList(nil), Placeholder: "https://github.com/<owner>/<repo>",
		Asks:      "Browse all lists the plugins that they offer, and an install by name takes the plugin from there.",
		checkList: checkRegistries, file: listText{spaces: true, joiner: ", ", none: true},
		bind: func(s *Settings) any { return &s.Plugins.Registries },
	},
	// Ember: read by the Ember store (internal/store/ember), live.
	{
		Key: KeyEmberEnabled, Group: GroupEmber, Page: PageEmber, Section: "experiment", Type: Bool, Title: "Enable Ember",
		Description: "Experimental. Pins Ember above your threads. " +
			"Its memory and task board live under ~/.code-foundry/residents/ember. Nothing else changes while it is off.",
		Default: "false",
		bind:    func(s *Settings) any { return &s.Ember.Enabled },
	},
	{
		Key: KeyEmberAutonomy, Group: GroupEmber, Page: PageEmber, Section: "decisions", DependsOn: KeyEmberEnabled, Type: Enum, Title: "Autonomy",
		Description: "When Ember should ask before choosing an approach. Permissions stay the same.",
		Enum:        []string{"consult", "balanced", "independent"}, EnumLabels: []string{"Check in early", "Use judgment", "Work independently"},
		EnumDescriptions: []string{
			"Ask when there are several reasonable approaches. Handle routine steps without asking.",
			"Follow existing patterns for reversible choices. Ask when the tradeoff affects the result.",
			"Choose a reversible approach even without a precedent. Keep independent work moving while you decide.",
		},
		EnumExamples: []string{"", "", ""},
		Default:      "balanced", UserOnly: true,
		bind: func(s *Settings) any { return &s.Ember.Autonomy },
	},
	{
		Key: KeyEmberInterruptions, Group: GroupEmber, Page: PageEmber, Section: "decisions", DependsOn: KeyEmberEnabled, Type: Enum, Title: "Interruptions",
		Description: "How Ember groups progress and which updates reach the Dock. Alerts follow your notification settings.",
		Enum:        []string{"decisions", "grouped", "frequent"}, EnumLabels: []string{"Decisions only", "Grouped updates", "Frequent updates"},
		EnumDescriptions: []string{
			"Save results for a final summary. Only requests for input reach the Dock.",
			"Group related results in one update. Unread replies add a Dock badge. Only requests for input trigger alerts.",
			"Share progress at each milestone. Unread replies and requests for input both trigger Dock alerts.",
		},
		EnumExamples: []string{"", "", ""},
		Default:      "grouped", UserOnly: true,
		bind: func(s *Settings) any { return &s.Ember.Interruptions },
	},
	{
		Key: KeyEmberModel, Group: GroupEmber, Page: PageEmber, Section: "models", Row: "ember-model", DependsOn: KeyEmberEnabled, Type: Enum, Title: "Model",
		Description: "The model Ember runs on. Changes apply at once.",
		Enum:        command.ThreadModels, EnumLabels: model.Labels(), EnumReplaced: model.Retired(), Default: model.EmberDefault,
		bind: func(s *Settings) any { return &s.Ember.Model },
	},
	{
		Key: KeyEmberEffort, Group: GroupEmber, Page: PageEmber, Section: "models", Row: "ember-model", DependsOn: KeyEmberEnabled, Type: Enum, Title: "Reasoning",
		Description: "Ember's reasoning level.",
		Enum:        emberEfforts, EnumLabels: model.EffortLabels(emberEfforts), Default: "high",
		bind: func(s *Settings) any { return &s.Ember.Effort },
	},
	{
		Key: KeyEmberWorkerModels, Group: GroupEmber, Page: PageEmber, Section: "models", DependsOn: KeyEmberEnabled, Type: List, Title: "Worker threads",
		Description: "Models for Ember's worker threads. With several, new workers take turns.",
		Default:     settingvalue.EncodeList(model.EmberWorkersDefault), Placeholder: strings.Join(model.EmberWorkersDefault, ", "),
		checkList: checkModelList, file: listText{joiner: ", "},
		bind: func(s *Settings) any { return &s.Ember.WorkerModels },
	},
	{
		Key: KeyEmberWorkerEffort, Group: GroupEmber, Page: PageEmber, Section: "models", DependsOn: KeyEmberEnabled, Type: Enum, Title: "Worker reasoning",
		Description: "The reasoning level of Ember's worker threads.",
		Enum:        command.ThreadEfforts, EnumLabels: model.EffortLabels(command.ThreadEfforts), EnumReplaced: model.RetiredEfforts(), Default: "high",
		bind: func(s *Settings) any { return &s.Ember.WorkerEffort },
	},
	{
		Key: KeyEmberEpochTokens, Group: GroupEmber, Page: PageEmber, Section: "sessions", DependsOn: KeyEmberEnabled, Unit: "tokens", Type: Int, Title: "Context limit",
		Description: "Start a fresh session once Ember's context passes this many tokens. A fresh session starts near 25K.",
		Default:     strconv.Itoa(defaultEmberEpochTokens), Min: 50000, Max: 1000000,
		bind: func(s *Settings) any { return &s.Ember.EpochContextTokens },
	},
	{
		Key: KeyEmberEpochHours, Group: GroupEmber, Page: PageEmber, Section: "sessions", DependsOn: KeyEmberEnabled, Unit: "h", Type: Int, Title: "Session age limit",
		Description: "Start a fresh session once the current one is this many hours old.",
		Default:     strconv.Itoa(defaultEmberEpochHours), Min: 1, Max: 720,
		bind: func(s *Settings) any { return &s.Ember.EpochMaxHours },
	},
	// Advanced › Executables.
	{
		Key: KeyClaudePath, Group: GroupAdvanced, Page: PageAdvanced, Section: "executables", Type: Path, Title: "claude executable",
		Description: "Path to claude. Empty finds it on PATH.",
		Placeholder: "claude (from PATH)", Restart: true, check: checkExecutable,
		Asks: "Every thread runs it as Claude, outside any sandbox.",
		bind: func(s *Settings) any { return &s.Advanced.ClaudePath },
	},
	{
		Key: KeyGhPath, Group: GroupAdvanced, Page: PageAdvanced, Section: "executables", Type: Path, Title: "gh executable",
		Description: "Path to gh. Empty finds it on PATH or where Homebrew installs it.",
		Placeholder: "gh (from PATH)", Restart: true, check: checkExecutable,
		Asks: "Code Foundry runs it for all that it does on GitHub, outside the sandbox.",
		bind: func(s *Settings) any { return &s.Advanced.GhPath },
	},
	// Advanced › Threads.
	{
		Key: KeyCacheTTL, Group: GroupThreads, Page: PageAdvanced, Section: "threads", Unit: "s", Type: Int, Title: "Prompt cache lifetime",
		Description: "How long the Claude API keeps a conversation's prompt cache (1 hour on Bedrock and the Anthropic API). Code Foundry uses this to tell when a thread's cache has expired. It doesn't change the API.",
		Default:     strconv.Itoa(defaultCacheTTL), Min: 60, Max: 86400,
		bind: func(s *Settings) any { return &s.Threads.CacheTTLSeconds },
	},
	{
		Key: KeyCloseGrace, Group: GroupThreads, Page: PageAdvanced, Section: "threads", Unit: "s", Type: Int, Title: "Close grace period",
		Description: "How long a closing thread waits for Claude to exit before it is force-quit.",
		Default:     strconv.Itoa(defaultCloseGrace), Min: 1, Max: 120, Restart: true,
		bind: func(s *Settings) any { return &s.Threads.CloseGraceSeconds },
	},
	// Advanced › Logging.
	{
		Key: KeyLogLevel, Group: GroupAdvanced, Page: PageAdvanced, Section: "logging", Type: Enum, Title: "Log level",
		Description: "Lowest level written to logs/daemon.log.",
		Enum:        []string{"debug", "info", "warning", "error"}, EnumLabels: []string{"Debug", "Info", "Warning", "Error"}, Default: "info",
		bind: func(s *Settings) any { return &s.Advanced.LogLevel },
	},
})

// themeField is a theme slot on Appearance › Theme: an Enum of the scheme's themes, the
// user's own first (store/usertheme), then the GUI's catalog (internal/theme), labelled
// with their names. A theme of the other scheme is refused with a message that says so.
// A value on disk that names no theme now (a theme removed later, a user theme deleted
// or whose file no longer reads) is rejected like any value: reported in Issues and
// logged once, the file left as it is. It shows the default, or, for a user theme that
// went away, the theme it was copied from (theme.Set.Fallback).
func themeField(key, scheme, title, desc string, bind func(s *Settings) any) Field {
	return Field{
		Key: key, Group: GroupAppearance, Page: PageAppearance, Section: "theme", Type: Enum, Title: title, Description: desc,
		Default: theme.Default(scheme), bind: bind, themeScheme: scheme,
	}.withThemes(theme.Set{})
}

// withThemes fills a theme slot's choices and checks from set; other fields are
// returned as they are.
func (f Field) withThemes(set theme.Set) Field {
	scheme := f.themeScheme
	if scheme == "" {
		return f
	}
	f.Enum, f.EnumLabels = set.IDs(scheme), set.Names(scheme)
	f.unlisted = func(v string) error { return set.Check(v, scheme) }
	f.fallback = func(v string) (string, string) {
		id := set.Fallback(v, scheme)
		if id == "" {
			return "", ""
		}
		t, _ := set.ByID(id)
		return id, fmt.Sprintf("showing %s (%q), the theme it was copied from", t.Name, id)
	}
	return f
}

// StaticFields are every field except the per-command keybindings, in display order. The
// theme slots have the curated themes.
func StaticFields() []Field { return slices.Clone(staticFields) }

// fieldsFor is staticFields with the theme slots' choices from themes.
func fieldsFor(themes theme.Set) []Field {
	out := slices.Clone(staticFields)
	for i, f := range out {
		out[i] = f.withThemes(themes)
	}
	return out
}

// CommandInfo is what the keybinding fields need to know about a call of a registry command:
// the command itself, or one of its rows (command.Row).
type CommandInfo struct {
	// Name is the call as a person writes it, "tab.close" or "pane.focus left", and what the
	// settings call its keybinding.
	Name        string
	Title       string
	Description string
	Category    string
	Keybindings []string
	// NoKeybinding: a chord is no use for the call (command.Command.NoKeybinding).
	// It gets no keybinding field, and an override for it is rejected.
	NoKeybinding bool
	// KeybindingsYield: its default chords give way to an override that binds one of them
	// to another command (command.Command.KeybindingsYield).
	KeybindingsYield bool
	// Args are the command's arguments, to read a call that is spelled in another way.
	Args []command.ArgSpec
}

// CommandInfos are the calls of listed commands, each with its default chords and not those that
// the user's overrides gave it: the store applies the overrides itself.
func CommandInfos(listed []command.Listed) []CommandInfo {
	out := make([]CommandInfo, 0, len(listed))
	for _, l := range listed {
		for _, c := range l.Calls {
			out = append(out, CommandInfo{
				Name: c.Call, Title: c.Title, Description: c.Description, Category: c.Category, Keybindings: c.DefaultKeybindings,
				NoKeybinding: c.NoKeybinding, KeybindingsYield: c.KeybindingsYield, Args: l.Args,
			})
		}
	}
	return out
}

// sortCommands sorts commands by category, then title, like the palette.
func sortCommands(cmds []CommandInfo) []CommandInfo {
	sorted := slices.Clone(cmds)
	slices.SortFunc(sorted, func(a, b CommandInfo) int {
		if c := strings.Compare(a.Category, b.Category); c != 0 {
			return c
		}
		return strings.Compare(a.Title, b.Title)
	})
	return sorted
}

// categorySection is the keybindings page's section id for a command category: the
// category lowercased, spaces as dashes ("Pull Request" -> "pull-request").
func categorySection(category string) string {
	return strings.ReplaceAll(strings.ToLower(strings.TrimSpace(category)), " ", "-")
}

// keybindingFields returns one Keybinding field per bindable call, sorted by
// category then title like the palette. Each is in the keybindings page's section for
// its category, titled with the command's title less a "<Category>: " prefix.
func keybindingFields(cmds []CommandInfo) []Field {
	out := make([]Field, 0, len(cmds))
	for _, c := range sortCommands(cmds) {
		if c.NoKeybinding {
			continue
		}
		def := ""
		if len(c.Keybindings) > 0 {
			def, _ = command.NormalizeChord(c.Keybindings[0])
		}
		out = append(out, Field{
			Key: KeybindingKey(c.Name), Group: GroupKeybindings, Page: PageKeybindings, Section: categorySection(c.Category),
			// The section names the category, so "Git: Fetch" shows as "Fetch".
			Type: Keybinding, Title: strings.TrimPrefix(c.Title, c.Category+": "), Description: c.Description, Default: def, Placeholder: c.Name,
		})
	}
	return out
}

// pages returns Pages with the keybindings page's sections filled in: one per category
// that has a bindable command, in the palette's order (by category).
func pages(cmds []CommandInfo) []Page {
	var kb []Section
	for _, c := range sortCommands(cmds) {
		id := categorySection(c.Category)
		if c.NoKeybinding || (len(kb) > 0 && kb[len(kb)-1].ID == id) {
			continue
		}
		kb = append(kb, Section{ID: id, Title: c.Category})
	}
	out := make([]Page, len(Pages))
	for i, p := range Pages {
		p.Sections = slices.Clone(p.Sections)
		if p.ID == PageKeybindings {
			p.Sections = kb
		}
		out[i] = p
	}
	return out
}

// parse validates and canonicalizes a non-empty raw value for f.
func (f Field) parse(v string) (string, error) {
	var out string
	switch f.Type {
	case Bool:
		b, err := strconv.ParseBool(v)
		if err != nil {
			return "", fmt.Errorf("want true or false, got %q", v)
		}
		out = strconv.FormatBool(b)
	case Int:
		n, err := strconv.Atoi(strings.TrimSpace(v))
		if err != nil {
			return "", fmt.Errorf("want an integer, got %q", v)
		}
		if n < f.Min || n > f.Max {
			return "", fmt.Errorf("want %d to %d, got %d", f.Min, f.Max, n)
		}
		out = strconv.Itoa(n)
	case Enum:
		if !slices.Contains(f.Enum, v) {
			if f.unlisted != nil {
				if err := f.unlisted(v); err != nil {
					return "", err
				}
			}
			return "", fmt.Errorf("want one of %s, got %q", enumList(f.Enum), v)
		}
		out = v
	case Path:
		if _, err := command.ExpandPath(v); err != nil {
			return "", err
		}
		out = v
	case Keybinding:
		if strings.EqualFold(strings.TrimSpace(v), KeybindingNone) {
			return KeybindingNone, nil
		}
		c, err := command.ValidateBinding(v)
		if err != nil {
			return "", err
		}
		out = c
	case List:
		return f.parseList(v)
	default:
		out = v
	}
	if f.check != nil {
		if err := f.check(out); err != nil {
			return "", err
		}
	}
	return out, nil
}

// parseList validates and canonicalizes a List field's value: its items trimmed, blanks
// dropped.
func (f Field) parseList(v string) (string, error) {
	given, err := settingvalue.DecodeList(v)
	if err != nil {
		return "", err
	}
	items := make([]string, 0, len(given))
	for _, item := range given {
		if item = strings.TrimSpace(item); item != "" {
			items = append(items, item)
		}
	}
	if f.checkList != nil {
		if err := f.checkList(items); err != nil {
			return "", err
		}
	}
	if err := f.file.holds(items); err != nil {
		return "", err
	}
	return settingvalue.EncodeList(items), nil
}

func enumList(vals []string) string {
	q := make([]string, len(vals))
	for i, v := range vals {
		q[i] = strconv.Quote(v)
	}
	return strings.Join(q, ", ")
}

// checkExecutable requires an existing, executable regular file.
func checkExecutable(v string) error {
	p, err := command.ExpandPath(v)
	if err != nil {
		return err
	}
	fi, err := os.Stat(p)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return fmt.Errorf("%s does not exist", p)
	case err != nil:
		return err
	case fi.IsDir() || fi.Mode()&0o111 == 0:
		return fmt.Errorf("%s is not an executable file", p)
	}
	return nil
}

// checkBackdropFile accepts "" or a plain, non-hidden file name: the backdrops directory
// is the only place appearance.backdrop_file can point.
func checkBackdropFile(v string) error {
	if v == "" {
		return nil
	}
	if strings.ContainsAny(v, `/\`) || strings.HasPrefix(v, ".") {
		return fmt.Errorf("want a file name in the backdrops folder, got %q", v)
	}
	return nil
}

// crossCheck is a rule over several keys' resolved values. Update runs it when the
// change sets one of keys and reports a refusal on the first of them it sets. Load and
// reload do not: a hand-edited file is not rewritten, and its readers fall back instead
// (custom without an image renders the forest art).
type crossCheck struct {
	keys  []string
	check func(o Options, values map[string]string) error
}

var crossChecks = []crossCheck{
	{keys: []string{KeyBackdrop, KeyBackdropFile}, check: checkBackdropChoice},
}

// crossIssues returns the cross checks partial runs into, given the resolved values.
func crossIssues(o Options, partial, values map[string]string) []Issue {
	var out []Issue
	for _, c := range crossChecks {
		i := slices.IndexFunc(c.keys, func(k string) bool { _, ok := partial[k]; return ok })
		if i < 0 {
			continue
		}
		if err := c.check(o, values); err != nil {
			out = append(out, Issue{c.keys[i], err.Error()})
		}
	}
	return out
}

// checkBackdropChoice refuses appearance.backdrop = custom without an image to show:
// appearance.backdrop_file empty, or (with Options.BackdropsDir) naming no regular file in
// the backdrops directory. Images are added on the settings page, which selects each one.
func checkBackdropChoice(o Options, values map[string]string) error {
	if values[KeyBackdrop] != BackdropCustom {
		return nil
	}
	file := values[KeyBackdropFile]
	if file == "" {
		return errors.New("custom needs an image: add one under Settings › Appearance › Backdrop first")
	}
	if o.BackdropsDir == "" {
		return nil
	}
	if fi, err := os.Lstat(filepath.Join(o.BackdropsDir, file)); err != nil || !fi.Mode().IsRegular() {
		return fmt.Errorf("custom needs an image, and %q is not in the backdrops folder", file)
	}
	return nil
}

var backgroundName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

// checkFonts wants a font: with none, the terminal has nothing to draw with.
func checkFonts(fonts []string) error {
	if len(fonts) == 0 {
		return errors.New("want at least one font")
	}
	return nil
}

func checkPausedBackground(names []string) error {
	for _, name := range names {
		if !backgroundName.MatchString(name) {
			return fmt.Errorf("%q is not a plugin name", name)
		}
	}
	return nil
}

// checkRegistries validates plugins.registries: every entry a registry URL.
func checkRegistries(urls []string) error {
	_, err := registry.ParseList(urls)
	return err
}

// SnoozePullRequestEvents are the pull request events threads.snooze_events takes, in the
// Until event menu's order (thread.SnoozeConditions without the CLI's checks-passed and
// checks-failed).
var SnoozePullRequestEvents = []string{"checks-done", "review", "merged", "comment", "head-pushed", "closed", "review-requested"}

// snoozePluginEvent is a plugin wake source in threads.snooze_events.
var snoozePluginEvent = regexp.MustCompile(`^plugin:[a-z0-9][a-z0-9-]{0,63}/[a-z0-9-]{1,64}$`)

// checkSnoozeEvents checks threads.snooze_events: known pull request events and
// plugin:<plugin>/<source> words.
func checkSnoozeEvents(words []string) error {
	for _, w := range words {
		if !slices.Contains(SnoozePullRequestEvents, w) && !snoozePluginEvent.MatchString(w) {
			return fmt.Errorf("%q is not a pull request event (%s) or plugin:<plugin>/<source>", w, strings.Join(SnoozePullRequestEvents, ", "))
		}
	}
	return nil
}
