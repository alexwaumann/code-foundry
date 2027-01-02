package pageapi

import "time"

// The installed plugins and what can be installed. What a plugin keeps in the Keychain is nowhere
// here, not even its names.
var (
	// PluginList is plugin.list.
	PluginList = watch[PluginListArgs, Plugins]("plugin.list", AnyPage, "The installed plugins: their version, how each runs, its update, the commands, surfaces and wakes it adds, and what it adds to the environment of new threads. Of the variables it gives the names, never the values, which can be tokens. Select what you show: the environment is read apart, and only for who selects it or everything.")
	// PluginLogs is plugin.logs.
	PluginLogs = watch[PluginLogsArgs, PluginLog]("plugin.logs", AnyPage, "The newest lines of a plugin's log. The app keeps the last 1000. A watch gives the newest ones again when there are more, at most ten times a second. The text is the plugin's own, and the app does not look for secrets in it.")
	// PluginSearch is plugin.search.
	PluginSearch = watch[PluginSearchArgs, PluginCatalog]("plugin.search", AnyPage, "The plugins that the registries offer, and how each stands to the installed one. The app reads a registry again after an hour, when somebody asks.")
)

// PluginListArgs are plugin.list's.
type PluginListArgs struct {
	Plugin string `json:"plugin,omitempty" doc:"Only the one with this name. One that is not installed is an error."`
}

// PluginSearchArgs are plugin.search's.
type PluginSearchArgs struct {
	Query string `json:"query,omitempty" doc:"Words that all have to be in the name, the display name or the description, in any case. Every plugin if left out."`
	Fresh bool   `json:"fresh,omitempty" doc:"Read the registries again now rather than what the app read in the last hour. A watch gets what the reads bring."`
}

// Plugins is plugin.list's result.
type Plugins struct {
	Items      []PluginDetails `json:"items" doc:"By name."`
	PluginsDir string          `json:"pluginsDir" doc:"Where they are installed."`
	DataDir    string          `json:"dataDir" doc:"Where each has a folder of its own for its data."`
}

// PluginState is how a plugin runs.
type PluginState string

func (PluginState) Values() []string {
	return []string{"disabled", "starting", "running", "crashed", "stopping", "stopped", "failed", "incompatible"}
}

// PluginUpdateNeed is what has to be updated before this Code Foundry runs a plugin.
type PluginUpdateNeed string

func (PluginUpdateNeed) Values() []string {
	return []string{"plugin", "app"}
}

// PluginDetails is an installed plugin.
type PluginDetails struct {
	Name            string               `json:"name"`
	DisplayName     string               `json:"displayName"`
	Version         string               `json:"version,omitempty"`
	Description     string               `json:"description,omitempty"`
	State           PluginState          `json:"state" doc:"crashed is tried again at nextRestartAt. failed is not. incompatible was made for another Code Foundry, whether it is enabled or not: see needsUpdate."`
	NeedsUpdate     PluginUpdateNeed     `json:"needsUpdate,omitempty" doc:"With incompatible: plugin if it was made for an older Code Foundry, app if it needs a newer one."`
	Enabled         bool                 `json:"enabled"`
	NeedsConsent    bool                 `json:"needsConsent" doc:"The user has not agreed to it yet, so it cannot run."`
	ConsentText     string               `json:"consentText,omitempty" doc:"What the user is asked."`
	ConsentedAt     time.Time            `json:"consentedAt,omitzero"`
	Error           string               `json:"error,omitempty" doc:"What last went wrong with its process, such as why it crashed or did not start."`
	Issues          []string             `json:"issues" doc:"What is wrong with its manifest."`
	StartedAt       time.Time            `json:"startedAt,omitzero"`
	NextRestartAt   time.Time            `json:"nextRestartAt,omitzero"`
	Restarts        int32                `json:"restarts" doc:"How often it crashed since the user last turned it on."`
	Pid             int32                `json:"pid,omitempty" doc:"Of its process, while it has one."`
	UpdateAvailable bool                 `json:"updateAvailable"`
	UpdateVersion   string               `json:"updateVersion,omitempty"`
	UpdateRegistry  string               `json:"updateRegistry,omitempty"`
	HeldUpdate      *PluginHostNeed      `json:"heldUpdate,omitempty" doc:"A newer version that this Code Foundry is too old for."`
	Commands        []PluginCommand      `json:"commands"`
	Surfaces        []PluginSurface      `json:"surfaces"`
	Wakes           []PluginWake         `json:"wakes" doc:"The events that a thread can wait for."`
	Skills          []PluginSkill        `json:"skills" doc:"The skills that it teaches every thread while it is enabled."`
	Install         *PluginInstallSource `json:"install,omitempty" doc:"Where it came from. Left out if somebody put it in the folder."`
	Dir             string               `json:"dir,omitempty" doc:"Its folder. Left out for one that comes with the app and has none."`
	LogPath         string               `json:"logPath"`
	Dev             bool                 `json:"dev,omitempty" doc:"It is a link to a folder that somebody works in."`
	DevPath         string               `json:"devPath,omitempty"`
	DevWatch        bool                 `json:"devWatch,omitempty" doc:"It is built again when a file there changes."`
	DevBuild        *PluginDevBuild      `json:"devBuild,omitempty"`
	Protocol        int32                `json:"protocol,omitempty" doc:"Of the plugin SDK that it was built with, as it said when it started. Left out until it ran."`
	MinHostVersion  string               `json:"minHostVersion,omitempty" doc:"The oldest Code Foundry it runs on."`
	BackgroundTabs  bool                 `json:"backgroundTabs,omitempty" doc:"Its tabs go on while they are hidden."`
	Environment     *PluginEnvironment   `json:"environment,omitempty" doc:"What it adds to the environment of new threads. Left out when it adds nothing."`
	BuiltIn         bool                 `json:"builtIn,omitempty" doc:"It comes with the app and draws one of its views: always on, and it cannot be turned off or removed. A copy of it is an ordinary plugin."`
}

// PluginHostNeed is a version of a plugin that needs a newer Code Foundry.
type PluginHostNeed struct {
	Version        string `json:"version"`
	MinHostVersion string `json:"minHostVersion,omitempty" doc:"The oldest that runs it, if its author said which."`
	HostVersion    string `json:"hostVersion" doc:"The one that runs."`
}

// PluginCommand is a command that a plugin adds.
type PluginCommand struct {
	Name        string       `json:"name" doc:"Its whole name: plugin.<plugin>.<command>."`
	Title       string       `json:"title"`
	Description string       `json:"description,omitempty"`
	Menus       []PluginMenu `json:"menus" doc:"The app's menus that offer it for their thread or pull request."`
}

// PluginMenu is a menu of the app's that offers plugins' commands for what it belongs to: a
// thread's (its header's, its tab's and its sidebar row's) or a pull request's.
type PluginMenu string

func (PluginMenu) Values() []string { return []string{"thread", "pr"} }

// PluginSkill is a skill that a plugin teaches every thread.
type PluginSkill struct {
	Name        string `json:"name" doc:"What a thread calls it, without the slash: the plugin's name, or the plugin's name, a hyphen and the skill's folder."`
	Description string `json:"description" doc:"When a thread uses it, in the plugin's words."`
	Enabled     bool   `json:"enabled" doc:"The user's switch, on unless they turned it off. Threads have it while it is on and the plugin is enabled."`
}

// PluginSurface is a tab or a page that a plugin adds.
type PluginSurface struct {
	ID          string      `json:"id"`
	Title       string      `json:"title"`
	Icon        string      `json:"icon,omitempty"`
	Scope       PluginScope `json:"scope" doc:"What each is about."`
	When        string      `json:"when,omitempty" doc:"The condition under which it is offered."`
	ShowCommand string      `json:"showCommand" doc:"The command that opens it. It can be \"\" for a view's built-in, which has none: the app's command for that view opens it."`
	Kind        string      `json:"kind" doc:"Its whole name: plugin.<plugin>.<id>."`
	Provides    string      `json:"provides,omitempty" doc:"The app's view that it can stand in for."`
	BuiltInFor  string      `json:"builtInFor,omitempty" doc:"The app's view that it draws unless the user chose another, as the app's own."`
	Files       []string    `json:"files" doc:"With provides file: globs on a file's name, such as *.csv, for the files it draws. Others are drawn as if it were not chosen. Empty: every file."`
	Gallery     bool        `json:"gallery" doc:"With provides file: it draws the app's Gallery tabs too, several images at once."`
}

// PluginScope is what one tab or page of a plugin is about.
type PluginScope string

func (PluginScope) Values() []string {
	return []string{"global", "thread", "project", "workspace", "worktree", "pr", "item", "file"}
}

// PluginWakeArgType is what the text of such an argument stands for.
type PluginWakeArgType string

func (PluginWakeArgType) Values() []string {
	return []string{"string", "int", "bool", "enum", "duration"}
}

// PluginWakeContext is what of the waiting thread an argument is when nobody gives it.
type PluginWakeContext string

func (PluginWakeContext) Values() []string { return []string{"thread", "pr", "project"} }

// PluginWake is an event of a plugin that a thread can wait for.
type PluginWake struct {
	Name          string          `json:"name"`
	Title         string          `json:"title"`
	Description   string          `json:"description,omitempty"`
	Args          []PluginWakeArg `json:"args"`
	SubscribeLine string          `json:"subscribeLine" doc:"The shortest command that waits for it."`
}

// PluginWakeArg is an argument of such an event.
type PluginWakeArg struct {
	Name         string            `json:"name"`
	Type         PluginWakeArgType `json:"type"`
	Description  string            `json:"description,omitempty"`
	Required     bool              `json:"required,omitempty"`
	EnumValues   []string          `json:"enumValues"`
	DefaultValue string            `json:"defaultValue,omitempty"`
	Context      PluginWakeContext `json:"context,omitempty" doc:"Where its value comes from if it is left out: it is then the waiting thread's."`
}

// PluginSourceKind is what sort of place a plugin came from.
type PluginSourceKind string

func (PluginSourceKind) Values() []string { return []string{"registry", "github", "path", "bundled"} }

// PluginInstallSource is where a plugin came from.
type PluginInstallSource struct {
	Kind        PluginSourceKind `json:"kind"`
	Source      string           `json:"source" doc:"The registry's address, owner/repo, or the folder."`
	Version     string           `json:"version"`
	Sha256      string           `json:"sha256,omitempty"`
	InstalledAt time.Time        `json:"installedAt,omitzero"`
}

// PluginDevBuildState is how a plugin's last build went.
type PluginDevBuildState string

func (PluginDevBuildState) Values() []string {
	return []string{"running", "done", "failed"}
}

// PluginDevBuild is the build of a plugin that somebody works on.
type PluginDevBuild struct {
	Command  string              `json:"command,omitempty" doc:"Left out for one whose pages the app builds itself."`
	State    PluginDevBuildState `json:"state,omitempty" doc:"Left out when it is not built yet."`
	ExitCode *int32              `json:"exitCode,omitempty" doc:"Of the last build that ended, at endedAt: 0 when it went well, -1 if it did not start or took too long. Left out before one ended."`
	EndedAt  time.Time           `json:"endedAt,omitzero"`
}

// PluginLogsArgs are plugin.logs'.
type PluginLogsArgs struct {
	Plugin string `json:"plugin" doc:"As plugin.list gives it."`
	Limit  int    `json:"limit,omitempty" min:"1" doc:"How many lines: 200 if left out, 1000 at most. There are fewer when they are long."`
	Before string `json:"before,omitempty" doc:"before of a page: the lines before that page, the last of them."`
	After  string `json:"after,omitempty" doc:"after of a page: the lines after that page, the first of them. Not with before."`
}

// PluginLog is plugin.logs' result. A log is read from its end back, and on from a line, so it
// has before and after where a list read one way has more and next.
type PluginLog struct {
	Items  []PluginLogLine `json:"items" doc:"Oldest first."`
	Before string          `json:"before,omitempty" doc:"The app has lines before these: give it as before to read them. Left out when it has none."`
	After  string          `json:"after,omitempty" doc:"There are lines after these: give it as after to read them. Left out when these are the newest."`
	Path   string          `json:"path" doc:"The log file, which goes back further."`
}

// PluginLogSource is who wrote a line of a plugin's log.
type PluginLogSource string

func (PluginLogSource) Values() []string { return []string{"log", "stderr", "build", "host"} }

// PluginLogLevel is how bad a logged line is.
type PluginLogLevel string

func (PluginLogLevel) Values() []string { return []string{"debug", "info", "warning", "error"} }

// PluginLogLine is one line of a plugin's log.
type PluginLogLine struct {
	Seq       int32           `json:"seq" doc:"Grows by one a line, and starts at 1 again when the app's daemon does."`
	CreatedAt time.Time       `json:"createdAt,omitzero"`
	Source    PluginLogSource `json:"source" doc:"log and stderr are the plugin's, build is its build's, host is the app's."`
	Level     PluginLogLevel  `json:"level,omitempty" doc:"Of a line that the plugin logged."`
	Text      string          `json:"text"`
}

// PluginEnvironment is what one plugin adds to new threads.
type PluginEnvironment struct {
	Plugin      string                  `json:"plugin"`
	Variables   []string                `json:"variables" doc:"The names alone."`
	PathPrepend []string                `json:"pathPrepend" doc:"Folders put before the others in PATH."`
	AddDirs     []string                `json:"addDirs" doc:"Folders that Claude may work in as well."`
	Scope       *PluginEnvironmentScope `json:"scope,omitempty" doc:"The threads that get it. Left out when every thread does, with or without a project."`
	Issues      []string                `json:"issues" doc:"What was refused, and why."`
	UpdatedAt   time.Time               `json:"updatedAt,omitzero"`
}

// PluginEnvironmentScope is exactly the threads that get what a plugin adds.
type PluginEnvironmentScope struct {
	Projects  []string `json:"projects" doc:"The ids of the projects whose threads get it."`
	NoProject bool     `json:"noProject,omitempty" doc:"Threads without a project get it."`
}

// PluginRelation is how a plugin on offer stands to the installed one.
type PluginRelation string

func (PluginRelation) Values() []string {
	return []string{"not-installed", "installed", "update", "dev", "other-source"}
}

// PluginCatalog is plugin.search's result.
type PluginCatalog struct {
	Entries    []PluginOffer    `json:"entries" doc:"By name."`
	Registries []PluginRegistry `json:"registries"`
	Platform   string           `json:"platform" doc:"This Mac's, such as darwin/arm64."`
}

// PluginOffer is a plugin that can be installed.
type PluginOffer struct {
	Name             string           `json:"name" doc:"plugin.list has the installed one of this name."`
	DisplayName      string           `json:"displayName"`
	Description      string           `json:"description,omitempty"`
	Repo             string           `json:"repo,omitempty" doc:"owner/name on GitHub."`
	Version          string           `json:"version"`
	Protocol         int32            `json:"protocol"`
	Registry         string           `json:"registry" doc:"The address of the registry, or the app's name for one that comes with it."`
	Bundled          bool             `json:"bundled,omitempty" doc:"It comes with the app."`
	Available        bool             `json:"available" doc:"There is a build for this Mac."`
	Relation         PluginRelation   `json:"relation" doc:"other-source: one of this name is installed from somewhere else."`
	InstalledVersion string           `json:"installedVersion,omitempty" doc:"Of the installed one of this name. Left out when none is."`
	UpdateAvailable  bool             `json:"updateAvailable,omitempty"`
	InstalledFrom    string           `json:"installedFrom,omitempty" doc:"Where, if relation is other-source."`
	MinHostVersion   string           `json:"minHostVersion,omitempty"`
	NeedsHost        *PluginHostNeed  `json:"needsHost,omitempty" doc:"This Code Foundry is too old for it."`
	NeedsUpdate      PluginUpdateNeed `json:"needsUpdate,omitempty" doc:"Why it cannot be installed here: plugin if it was made for an older Code Foundry, app if it needs a newer one."`
	Artifacts        []PluginArtifact `json:"artifacts" doc:"Its builds."`
}

// PluginArtifact is a build of a plugin.
type PluginArtifact struct {
	Platform string `json:"platform"`
	URL      string `json:"url"`
	Sha256   string `json:"sha256"`
}

// PluginRegistry is a registry as it was last read.
type PluginRegistry struct {
	URL       string    `json:"url"`
	FetchedAt time.Time `json:"fetchedAt,omitzero"`
	Cached    bool      `json:"cached,omitempty" doc:"This is what the app had from before."`
	Error     string    `json:"error,omitempty"`
	Plugins   int32     `json:"plugins" doc:"How many it lists."`
	Issues    []string  `json:"issues" doc:"What in it could not be used."`
}

// PluginInstalled is plugin.install's JSON.
type PluginInstalled struct {
	Plugin           PluginDetails `json:"plugin" doc:"As plugin.list has it now. needsConsent: it was not enabled, since the user has not agreed to it yet."`
	PreviousVersion  string        `json:"previousVersion,omitempty" doc:"The version it replaced."`
	Changed          bool          `json:"changed" doc:"False when that version was installed already and nothing was done."`
	Warnings         []string      `json:"warnings" doc:"Such as a download that could not be checked, or what is wrong with its manifest."`
	RemovedThreadIDs []string      `json:"removedThreadIds" doc:"With --force, the threads of the plugin of another source whose name it took, which were removed."`
}

// PluginUpdateList is plugin.update's --json.
type PluginUpdateList struct {
	Items []PluginUpdateOutcome `json:"items" doc:"Each plugin that has a newer version, also one that is not offered or was not installed."`
}

// PluginUpdateOutcome is one plugin in plugin.update's JSON.
type PluginUpdateOutcome struct {
	Name           string          `json:"name"`
	CurrentVersion string          `json:"currentVersion"`
	Version        string          `json:"version" doc:"The newer version."`
	Registry       string          `json:"registry"`
	Updated        bool            `json:"updated" doc:"It was installed. False with --check, and when it failed."`
	Error          string          `json:"error,omitempty" doc:"Why the update failed."`
	InstalledFrom  string          `json:"installedFrom,omitempty" doc:"It is not offered, since the plugin was installed from here and not from registry. plugin install --force switches."`
	NeedsHost      *PluginHostNeed `json:"needsHost,omitempty" doc:"It is not offered, since this Code Foundry is too old for it."`
}

// PluginUninstalled is plugin.uninstall's JSON.
type PluginUninstalled struct {
	Name             string   `json:"name"`
	Removed          string   `json:"removed,omitempty" doc:"The package or dev link that it deleted."`
	RemovedThreadIDs []string `json:"removedThreadIds"`
	Purged           []string `json:"purged" doc:"With --purge, what else it deleted: its data, secrets, logs and consent."`
}
