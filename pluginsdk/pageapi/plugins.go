package pageapi

import "time"

// The installed plugins and what can be installed. What a plugin keeps in the Keychain is nowhere
// here, not even its names.
var (
	// PluginList is plugin.list.
	PluginList = watch[None, Plugins]("plugin.list", AnyPage, "The installed plugins: their version, how each runs, its update, and the commands, surfaces and wakes it adds.")
	// PluginGet is plugin.get.
	PluginGet = watch[PluginArgs, PluginDetails]("plugin.get", AnyPage, "One installed plugin, as plugin.list has it.")
	// PluginLogs is plugin.logs.
	PluginLogs = watch[PluginLogsArgs, PluginLog]("plugin.logs", AnyPage, "The newest lines of a plugin's log. The app keeps the last 1000. A watch gives the newest ones again when there are more, at most ten times a second. The text is the plugin's own, and the app does not look for secrets in it.")
	// PluginEnvironments is plugin.environment.
	PluginEnvironments = watch[PluginEnvironmentArgs, PluginEnvironmentList]("plugin.environment", AnyPage, "What plugins add to the environment of new threads. Of the variables it gives the names, never the values, which can be tokens.")
	// PluginInstalls is plugin.installs.
	PluginInstalls = watch[None, PluginInstallList]("plugin.installs", AnyPage, "The installs and updates of plugins that run, with their progress, and the last 20 that ended since the app started.")
	// PluginBrowse is plugin.browse.
	PluginBrowse = watch[None, PluginCatalog]("plugin.browse", AnyPage, "The plugins that the registries offer, and how each stands to the installed one. The app reads a registry again after an hour, when somebody asks.")
	// PluginMenuCommands is plugin.menu.
	PluginMenuCommands = watch[PluginMenuArgs, PluginMenuList]("plugin.menu", AnyPage, "The plugins' commands that the app's menus of a thread or of a pull request offer for it, under Plugins, by plugin: each whose condition holds for that thread or pull request, or waits on what is not known yet. plugin.menu.run runs one.")
	// PluginMenuRun is plugin.menu.run.
	PluginMenuRun = action[PluginMenuRunArgs, None]("plugin.menu.run", AnyPage, changes(), "Run one of the commands that plugin.menu offers for a thread or a pull request, as the app's menu does: with that thread or pull request in its argument and as its context. It is refused when plugin.menu does not offer it there now, and asks the user what the command asks. The message is the command's.")
)

// PluginMenuArgs are plugin.menu's: the thread, or the pull request, whose menu it is.
type PluginMenuArgs struct {
	Thread string `json:"thread,omitempty" doc:"The thread's id. Not with repo."`
	Repo   string `json:"repo,omitempty" doc:"owner/name of the pull request, with number."`
	Number *int32 `json:"number,omitempty" min:"1"`
}

// PluginMenuList is plugin.menu's result.
type PluginMenuList struct {
	Groups []PluginMenuGroup `json:"groups" doc:"One for each plugin that offers a command here, by display name."`
}

// PluginMenuRunArgs are plugin.menu.run's.
type PluginMenuRunArgs struct {
	Command string `json:"command" doc:"Its whole name, as plugin.menu gives it: plugin.<plugin>.<command>."`
	PluginMenuArgs
}

// PluginArgs name an installed plugin.
type PluginArgs struct {
	Name string `json:"name" doc:"As plugin.list gives it."`
}

// Plugins is plugin.list's result.
type Plugins struct {
	Plugins    []PluginDetails `json:"plugins" doc:"By name."`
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
	Version         string               `json:"version"`
	Description     string               `json:"description"`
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
	UpdateVersion   string               `json:"updateVersion"`
	UpdateRegistry  string               `json:"updateRegistry,omitempty"`
	HeldUpdate      *PluginHostNeed      `json:"heldUpdate,omitempty" doc:"A newer version that this Code Foundry is too old for."`
	Commands        []PluginCommand      `json:"commands"`
	Surfaces        []PluginSurface      `json:"surfaces"`
	Wakes           []PluginWake         `json:"wakes" doc:"The events that a thread can wait for."`
	Skills          []PluginSkill        `json:"skills" doc:"The skills that it teaches every thread while it is enabled."`
	Install         *PluginInstallSource `json:"install,omitempty" doc:"Where it came from. Left out if somebody put it in the folder."`
	Dir             string               `json:"dir"`
	LogPath         string               `json:"logPath"`
	Dev             bool                 `json:"dev,omitempty" doc:"It is a link to a folder that somebody works in."`
	DevPath         string               `json:"devPath,omitempty"`
	DevWatch        bool                 `json:"devWatch,omitempty" doc:"It is built again when a file there changes."`
	DevBuild        *PluginDevBuild      `json:"devBuild,omitempty"`
	Protocol        int32                `json:"protocol,omitempty" doc:"Of the plugin SDK that it was built with, as it said when it started. Left out until it ran."`
	Capabilities    []string             `json:"capabilities" doc:"Of the plugin SDK, as it said when it started."`
	MinHostVersion  string               `json:"minHostVersion,omitempty" doc:"The oldest Code Foundry it runs on."`
	BackgroundTabs  bool                 `json:"backgroundTabs,omitempty" doc:"Its tabs go on while they are hidden."`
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

func (PluginMenu) Values() []string { return []string{"thread", "pull-request"} }

// PluginMenuGroup is one plugin's commands in a menu of the app's, for one thread or pull
// request.
type PluginMenuGroup struct {
	Plugin      string              `json:"plugin"`
	DisplayName string              `json:"displayName"`
	Commands    []PluginMenuCommand `json:"commands" doc:"In the order that the plugin declares them."`
}

// PluginMenuCommand is a plugin's command that a menu offers for its thread or pull request.
type PluginMenuCommand struct {
	Name    string `json:"name" doc:"Its whole name: plugin.<plugin>.<command>."`
	Title   string `json:"title"`
	Confirm bool   `json:"confirm" doc:"It asks the user before it runs."`
	Arg     string `json:"arg" doc:"Its argument that takes the thread's id or the pull request (owner/name#123)."`
	// Available is false only while its condition waits on what is not known yet, a pull
	// request's checks: one that does not hold is not offered at all.
	Available bool   `json:"available" doc:"False while its condition waits on what is not known yet, such as a pull request's checks. Run then, it says why it cannot."`
	Reason    string `json:"reason,omitempty" doc:"Why it is not available yet."`
}

// PluginSkill is a skill that a plugin teaches every thread.
type PluginSkill struct {
	Name        string `json:"name" doc:"What a thread calls it, without the slash: the plugin's name, or the plugin's name, a hyphen and the skill's folder."`
	Description string `json:"description" doc:"When a thread uses it, in the plugin's words."`
	Enabled     bool   `json:"enabled" doc:"The user's switch, on unless they turned it off. Threads have it while it is on and the plugin is enabled."`
}

// PluginSurface is a tab or a page that a plugin adds.
type PluginSurface struct {
	ID          string            `json:"id"`
	Title       string            `json:"title"`
	Icon        string            `json:"icon,omitempty"`
	Scope       PluginScope       `json:"scope" doc:"What each is about."`
	Placements  []PluginPlacement `json:"placements"`
	When        string            `json:"when,omitempty" doc:"The condition under which it is offered."`
	ShowCommand string            `json:"showCommand" doc:"The command that opens it."`
	Kind        string            `json:"kind" doc:"Its whole name: plugin.<plugin>.<id>."`
	Provides    string            `json:"provides,omitempty" doc:"The app's view that it can stand in for."`
}

// PluginScope is what one tab or page of a plugin is about.
type PluginScope string

func (PluginScope) Values() []string {
	return []string{"global", "thread", "project", "worktree", "pr", "item", "file"}
}

// PluginPlacement is where a plugin's page is offered.
type PluginPlacement string

func (PluginPlacement) Values() []string { return []string{"panel"} }

// PluginWakeScope is what one subscription to a plugin's event is about.
type PluginWakeScope string

func (PluginWakeScope) Values() []string { return []string{"global", "thread", "pr", "project"} }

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
	Scope         PluginWakeScope `json:"scope" doc:"What each is about."`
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
	Command  string              `json:"command"`
	State    PluginDevBuildState `json:"state,omitempty" doc:"Left out when it is not built yet."`
	ExitCode *int32              `json:"exitCode,omitempty" doc:"Of the last build that ended, at endedAt: 0 when it went well, -1 if it did not start or took too long. Left out before one ended."`
	EndedAt  time.Time           `json:"endedAt,omitzero"`
}

// PluginLogsArgs are plugin.logs'.
type PluginLogsArgs struct {
	Name   string `json:"name" doc:"The plugin, as plugin.list gives it."`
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

func (PluginLogLevel) Values() []string { return []string{"debug", "info", "warn", "error"} }

// PluginLogLine is one line of a plugin's log.
type PluginLogLine struct {
	Seq    int32           `json:"seq" doc:"Grows by one a line, and starts at 1 again when the app's daemon does."`
	At     time.Time       `json:"at,omitzero"`
	Source PluginLogSource `json:"source" doc:"log and stderr are the plugin's, build is its build's, host is the app's."`
	Level  PluginLogLevel  `json:"level,omitempty" doc:"Of a line that the plugin logged."`
	Text   string          `json:"text"`
}

// PluginEnvironmentArgs are plugin.environment's.
type PluginEnvironmentArgs struct {
	Name string `json:"name,omitempty" doc:"One plugin. Every one that adds something if left out."`
}

// PluginEnvironmentList is plugin.environment's result.
type PluginEnvironmentList struct {
	Environments []PluginEnvironment `json:"environments" doc:"By plugin. Empty for a plugin that adds nothing."`
}

// PluginEnvironment is what one plugin adds to new threads.
type PluginEnvironment struct {
	Plugin      string    `json:"plugin"`
	Variables   []string  `json:"variables" doc:"The names alone."`
	PathPrepend []string  `json:"pathPrepend" doc:"Folders put before the others in PATH."`
	AddDirs     []string  `json:"addDirs" doc:"Folders that Claude may work in as well."`
	Projects    []string  `json:"projects" doc:"The ids of the projects whose threads get it. Empty for all."`
	NoProject   bool      `json:"noProject,omitempty" doc:"Threads without a project get it as well."`
	Issues      []string  `json:"issues" doc:"What was refused, and why."`
	UpdatedAt   time.Time `json:"updatedAt,omitzero"`
}

// PluginInstallPhase is what an install is at.
type PluginInstallPhase string

func (PluginInstallPhase) Values() []string {
	return []string{"resolving", "downloading", "verifying", "extracting", "installing", "done", "failed"}
}

// PluginInstallList is plugin.installs' result.
type PluginInstallList struct {
	Installs []PluginInstall `json:"installs" doc:"The one that moved last first."`
}

// PluginInstall is one install or update.
type PluginInstall struct {
	Ref       string             `json:"ref" doc:"What was asked for: a plugin's name, owner/repo or a folder."`
	Name      string             `json:"name,omitempty" doc:"The plugin, once that is known."`
	Version   string             `json:"version,omitempty"`
	Phase     PluginInstallPhase `json:"phase" doc:"done and failed ended it."`
	Message   string             `json:"message" doc:"The phase in words, or why it failed."`
	Bytes     float64            `json:"bytes,omitempty" doc:"How much is downloaded, if that is known."`
	UpdatedAt time.Time          `json:"updatedAt,omitzero"`
}

// PluginRelation is how a plugin on offer stands to the installed one.
type PluginRelation string

func (PluginRelation) Values() []string {
	return []string{"not-installed", "installed", "update", "dev", "other-source"}
}

// PluginCatalog is plugin.browse's result.
type PluginCatalog struct {
	Entries    []PluginOffer    `json:"entries" doc:"By name."`
	Registries []PluginRegistry `json:"registries"`
	Platform   string           `json:"platform" doc:"This Mac's, such as darwin/arm64."`
}

// PluginOffer is a plugin that can be installed.
type PluginOffer struct {
	Name            string           `json:"name" doc:"plugin.get has the installed one of this name."`
	DisplayName     string           `json:"displayName"`
	Description     string           `json:"description"`
	Repo            string           `json:"repo,omitempty" doc:"owner/name on GitHub."`
	Version         string           `json:"version"`
	Protocol        int32            `json:"protocol"`
	Registry        string           `json:"registry" doc:"The address of the registry, or the app's name for one that comes with it."`
	Bundled         bool             `json:"bundled,omitempty" doc:"It comes with the app."`
	Available       bool             `json:"available" doc:"There is a build for this Mac."`
	Relation        PluginRelation   `json:"relation" doc:"other-source: one of this name is installed from somewhere else."`
	UpdateAvailable bool             `json:"updateAvailable,omitempty"`
	InstalledFrom   string           `json:"installedFrom,omitempty" doc:"Where, if relation is other-source."`
	MinHostVersion  string           `json:"minHostVersion,omitempty"`
	NeedsHost       *PluginHostNeed  `json:"needsHost,omitempty" doc:"This Code Foundry is too old for it."`
	NeedsUpdate     PluginUpdateNeed `json:"needsUpdate,omitempty" doc:"Why it cannot be installed here: plugin if it was made for an older Code Foundry, app if it needs a newer one."`
	Artifacts       []PluginArtifact `json:"artifacts" doc:"Its builds."`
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
