package pageapi

import "time"

// The app itself.
var (
	// AppStatusRead is app.status.
	AppStatusRead = watch[None, AppStatus]("app.status", AnyPage, "Which version of Code Foundry runs and its source, whether there is a newer one and how far its download is, the daemon's process, and whether the user has the window in front. update.progress moves several times a second during a download, so leave it out of select if you do not show it.")
	// DaemonCapabilities is daemon.capabilities.
	DaemonCapabilities = watch[None, Capabilities]("daemon.capabilities", AnyPage, "What Code Foundry can do: its commands, the pages and panels they open, what it draws of a reply, and the skills every thread gets. It is long, so select a part. What plugins add is in plugin.list, installed skills in skill.installed, and settings in settings.get.")
)

// AppStatus is app.status's result.
type AppStatus struct {
	Version     string       `json:"version" doc:"dev for a build from source."`
	Commit      string       `json:"commit,omitempty" doc:"What it was built from."`
	GoVersion   string       `json:"goVersion,omitempty" doc:"The Go it was built with, when the build says."`
	SourceURL   string       `json:"sourceUrl" doc:"That commit's source on the web, or the repository."`
	SourceRef   string       `json:"sourceRef,omitempty" doc:"The tag or commit of that."`
	WelcomePage string       `json:"welcomePage" doc:"The path of the page the app shows first."`
	Daemon      AppDaemon    `json:"daemon"`
	Window      AppWindow    `json:"window"`
	Update      UpdateStatus `json:"update"`
}

// AppDaemon is the daemon's process.
type AppDaemon struct {
	PID       int       `json:"pid"`
	StartedAt time.Time `json:"startedAt,omitzero"`
	Home      string    `json:"home" doc:"The folder of the app's settings and data."`
	Socket    string    `json:"socket" doc:"The Unix socket the CLI and the window talk to it on."`
}

// AppWindowState is how much of the app's window can be seen.
type AppWindowState string

func (AppWindowState) Values() []string { return []string{"none", "background", "foreground"} }

// AppWindow is whether the user has the app in front.
type AppWindow struct {
	State    AppWindowState `json:"state" doc:"none: no window is open. background: every window is hidden, minimized, on another desktop or covered. foreground: one can be seen, at least in part."`
	Attended bool           `json:"attended" doc:"A window that can be seen has the focus: the user is looking at the app."`
	Windows  int            `json:"windows" doc:"How many windows are open."`
}

// Capabilities is daemon.capabilities' result.
type Capabilities struct {
	Commands  []CapabilityCommand `json:"commands" doc:"Every command, also those of plugins, by category. Most buttons and menu items run one."`
	Pages     []CapabilityView    `json:"pages" doc:"The app's main pages."`
	Panels    []CapabilityView    `json:"panels" doc:"What opens as a tab beside a thread."`
	Rendering []CapabilityNote    `json:"rendering" doc:"What the app draws of a thread's reply."`
	Skills    []CapabilitySkill   `json:"skills" doc:"The skills that Code Foundry gives every thread."`
}

// CapabilityCommand is a command of the app.
type CapabilityCommand struct {
	Name     string `json:"name"`
	Title    string `json:"title"`
	Category string `json:"category"`
}

// CapabilityView is something the app shows, and the command that opens it.
type CapabilityView struct {
	Name        string `json:"name"`
	Command     string `json:"command"`
	Description string `json:"description"`
}

// CapabilityNote is one thing the app draws.
type CapabilityNote struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

// CapabilitySkill is a skill that comes with the app.
type CapabilitySkill struct {
	Name    string `json:"name"`
	Purpose string `json:"purpose"`
	Path    string `json:"path" doc:"Its SKILL.md."`
}

// UpdateState is how far an update is.
type UpdateState string

func (UpdateState) Values() []string {
	return []string{"idle", "available", "downloading", "downloaded", "installed", "restart-required", "failed"}
}

// UpdateChannel is which releases the app follows.
type UpdateChannel string

func (UpdateChannel) Values() []string { return []string{"stable", "tip"} }

// UpdateStatus is whether there is a newer Code Foundry, and how far its download is.
type UpdateStatus struct {
	State          UpdateState   `json:"state" doc:"downloaded installs when the user restarts the app. installed and restart-required only wait for the restart."`
	CurrentVersion string        `json:"currentVersion" doc:"The one that runs."`
	LatestVersion  string        `json:"latestVersion,omitempty" doc:"The newest of the channel, as of the last check. Left out before the first."`
	TargetVersion  string        `json:"targetVersion,omitempty" doc:"The one that state is about. Left out when that is idle."`
	Channel        UpdateChannel `json:"channel"`
	Enabled        bool          `json:"enabled" doc:"This build looks for updates."`
	DisabledReason string        `json:"disabledReason,omitempty" doc:"Why not, if it does not."`
	ReleaseRepo    string        `json:"releaseRepo,omitempty" doc:"The GitHub repository of the releases. Left out for a build that has none."`
	Refreshing     bool          `json:"refreshing" doc:"A check for a newer version runs now."`
	FetchedAt      time.Time     `json:"fetchedAt,omitzero" doc:"When the last check asked for the newest version. Left out before the first."`
	Error          string        `json:"error,omitempty" doc:"Why the last check failed."`
	NotesURL       string        `json:"notesUrl,omitempty" doc:"What is new in targetVersion."`
	Progress       string        `json:"progress,omitempty" doc:"The latest line of the download, while there is one."`
	FailureReason  string        `json:"failureReason,omitempty" doc:"Why the update failed, when state is failed."`
}
