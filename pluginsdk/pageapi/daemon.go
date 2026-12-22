package pageapi

import "time"

// The app itself.
var (
	// DaemonVersionRead is daemon.version.
	DaemonVersionRead = read[None, DaemonVersion]("daemon.version", AnyPage, "The version of Code Foundry that runs, and its source.")
	// DaemonCapabilities is daemon.capabilities.
	DaemonCapabilities = watch[None, Capabilities]("daemon.capabilities", AnyPage, "What Code Foundry can do: its commands, the pages and panels they open, what it draws of a reply, and the skills every thread gets. It is long, so select a part. What plugins add is in plugin.list, installed skills in skill.installed, and settings in settings.schema.")
	// UpdateGet is update.get.
	UpdateGet = watch[None, UpdateStatus]("update.get", AnyPage, "Whether there is a newer Code Foundry, and how far its download is. progress moves several times a second during one, so leave it out of select if you do not show it.")
)

// DaemonVersion is daemon.version's result.
type DaemonVersion struct {
	Version     string `json:"version" doc:"dev for a build from source."`
	Commit      string `json:"commit,omitempty" doc:"What it was built from."`
	GoVersion   string `json:"goVersion"`
	SourceURL   string `json:"sourceUrl" doc:"That commit's source on the web, or the repository."`
	SourceRef   string `json:"sourceRef,omitempty" doc:"The tag or commit of that."`
	WelcomePage string `json:"welcomePage" doc:"The path of the page the app shows first."`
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

// UpdateStatus is update.get's result.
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
