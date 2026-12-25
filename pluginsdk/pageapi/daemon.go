package pageapi

import "time"

// The app itself.
var (
	// AppStatusRead is app.status.
	AppStatusRead = watch[AppStatusArgs, AppStatus]("app.status", AnyPage, "Which version of Code Foundry runs and its source, whether there is a newer one and how far its download is, the daemon's process, whether the user has the window in front, and whether the Mac is online. update.progress moves several times a second during a download, so leave it out of select if you do not show it.")
)

// AppStatusArgs are app.status's.
type AppStatusArgs struct {
	Fresh bool `json:"fresh,omitempty" doc:"Ask GitHub for the newest version now, which takes the network, as the hourly check does: a newer one may then start to download. A watch gets what the hourly checks bring."`
}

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
	Network     NetworkState `json:"network,omitempty" doc:"Whether the Mac is online, as macOS says: online when it has a usable network path, offline when it has none or needs a connection made first. Left out before macOS answered. The app sends nothing out to find it."`
}

// NetworkState is whether the Mac is online.
type NetworkState string

func (NetworkState) Values() []string { return []string{"online", "offline"} }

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

// AppRestart is app.restart's JSON result.
type AppRestart struct {
	ThreadsInterrupted int `json:"threadsInterrupted" doc:"The threads the restart cut off."`
	// Windows is how many app windows heard the restart and relaunch; 0 when none is
	// connected (nothing relaunches; `code-foundry app open` opens one).
	Windows int `json:"windows"`
	// Installed is the downloaded version the restart installed first; left out when
	// nothing was downloaded.
	Installed string `json:"installed,omitempty"`
}

// DaemonStopped is daemon.stop's JSON result.
type DaemonStopped struct {
	ThreadsInterrupted int `json:"threadsInterrupted" doc:"The threads the stop cut off."`
}
