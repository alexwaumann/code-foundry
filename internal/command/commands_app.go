package command

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// UpdateBackend is what the app.* commands need of internal/api's Update.
type UpdateBackend interface {
	Get(context.Context, *connect.Request[v1.GetUpdateStatusRequest]) (*connect.Response[v1.GetUpdateStatusResponse], error)
	Check(context.Context, *connect.Request[v1.CheckForUpdateRequest]) (*connect.Response[v1.CheckForUpdateResponse], error)
	Download(context.Context, *connect.Request[v1.DownloadUpdateRequest]) (*connect.Response[v1.DownloadUpdateResponse], error)
	Install(context.Context) (*v1.UpdateStatus, error)
	Relaunch(context.Context) (int, error)
	RequestRestart(context.Context) (int, error)
}

// AppDeps are the dependencies of the app.* and daemon.* commands.
type AppDeps struct {
	Update UpdateBackend
	Thread ThreadBackend
	// Restart stops the daemon gracefully (Claude stops in every thread; a message
	// starts it again) shortly after the command returns; the next client auto-starts
	// the binary that is installed now. Nil makes app.restart fail.
	Restart func()
	// Stop is Restart that leaves the daemon off: no client starts it by itself until
	// daemon.start. Nil makes daemon.stop fail.
	Stop   func() error
	Daemon DaemonInfo
	// OpenWindow starts the app's window, which shows the one that runs when there is one: the
	// GUI next to this binary. It returns the program it started. Nil makes app.open fail.
	OpenWindow func() (string, error)
	// Unsaved is the user's unsaved text, which app.restart and daemon.stop end, and so ask
	// about, also with no window open. Nil holds none.
	Unsaved UnsavedTexts
}

// unsavedNote is what ending the daemon does to the user's unsaved text (UnsavedNote), "" with
// none.
func (d AppDeps) unsavedNote(unless string) string {
	if d.Unsaved == nil {
		return ""
	}
	return UnsavedNote(d.Unsaved.List(), unless)
}

// unsaved are the files whose unsaved text ending the daemon loses, sorted.
func (d AppDeps) unsaved() []string {
	if d.Unsaved == nil {
		return nil
	}
	var out []string
	for _, f := range d.Unsaved.List() {
		out = append(out, f.Path)
	}
	slices.Sort(out)
	return out
}

// askedUnsavedArg binds a yes to app.restart or daemon.stop to the unsaved text that its
// question named (Command.BindConfirm): the files, as JSON. When a file has unsaved text by the
// yes that the question did not name, nothing is done and the user is asked again, with its
// name (errAskedAgain). The CLI's --yes leaves it empty, and asked about nothing.
var askedUnsavedArg = ArgSpec{Name: "asked-unsaved", Type: String, Internal: ForQuestion,
	Description: "The files whose unsaved text the user was told is lost: another one by the yes asks again"}

// bindUnsaved is askedUnsavedArg's value for the question asked now.
func (d AppDeps) bindUnsaved(context.Context, Context, Args, string) string {
	files := d.unsaved()
	if files == nil {
		files = []string{}
	}
	b, _ := json.Marshal(files) // strings always encode
	return string(b)
}

// unsavedSinceAsked reports unsaved text of a file that the question a's yes answered did not
// name: that text would be lost by a yes that never mentioned it.
func (d AppDeps) unsavedSinceAsked(a Args) bool {
	v := a.String(askedUnsavedArg.Name)
	if v == "" {
		return false
	}
	var named []string
	if err := json.Unmarshal([]byte(v), &named); err != nil {
		return true
	}
	for _, p := range d.unsaved() {
		if !slices.Contains(named, p) {
			return true
		}
	}
	return false
}

// unsavedCard is what a card says of the unsaved text that ending the daemon loses: each file
// by its name, unless before the list. "" for none.
func (d AppDeps) unsavedCard(unless string) string {
	files := d.unsaved()
	if unless != "" {
		unless = ", " + unless
	}
	names := make([]string, len(files))
	for i, p := range files {
		names[i] = tildePath(p)
	}
	switch len(files) {
	case 0:
		return ""
	case 1:
		return "The unsaved text of " + names[0] + " is lost" + unless + "."
	}
	return fmt.Sprintf("The unsaved text of %d files is lost%s: %s.", len(files), unless, strings.Join(names, ", "))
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

// DaemonStarted is daemon.start's JSON result.
type DaemonStarted struct {
	PID     int  `json:"pid"`
	Started bool `json:"started" doc:"False when it ran already."`
}

// DaemonStopped is daemon.stop's JSON result.
type DaemonStopped struct {
	ThreadsInterrupted int `json:"threadsInterrupted" doc:"The threads the stop cut off."`
}

// updateOf is the update in app.status, read after the command has changed it.
func updateOf(s pageapi.AppStatus) any { return s.Update }

// updateStatus reads the updater's status; nil when the service is unavailable.
func updateStatus(ctx context.Context, u UpdateBackend) *v1.UpdateStatus {
	if u == nil { // a registry without a daemon
		return nil
	}
	res, err := u.Get(ctx, connect.NewRequest(&v1.GetUpdateStatusRequest{}))
	if err != nil {
		return nil
	}
	return res.Msg.GetStatus()
}

// installable reports whether app.update downloads at once: an update is available, or the
// last download or install failed and can be retried.
func installable(st *v1.UpdateStatus) bool {
	switch st.GetState() {
	case v1.UpdateState_UPDATE_STATE_AVAILABLE, v1.UpdateState_UPDATE_STATE_FAILED:
		return st.GetTargetVersion() != ""
	}
	return false
}

// UpdateSummary is a one-line description of an update status ("up to date",
// "v0.2.0 available", ...).
func UpdateSummary(st *v1.UpdateStatus) string {
	if st == nil {
		return "updater unavailable"
	}
	if !st.GetEnabled() {
		return "updates disabled (" + st.GetDisabledReason() + ")"
	}
	t := st.GetTargetVersion()
	switch st.GetState() {
	case v1.UpdateState_UPDATE_STATE_AVAILABLE:
		return t + " available"
	case v1.UpdateState_UPDATE_STATE_DOWNLOADING:
		return "downloading " + t
	case v1.UpdateState_UPDATE_STATE_DOWNLOADED:
		return t + " downloaded; restart Code Foundry to install it"
	case v1.UpdateState_UPDATE_STATE_INSTALLED:
		return t + " installed; restart Code Foundry to apply"
	case v1.UpdateState_UPDATE_STATE_RESTART_REQUIRED:
		return t + " installed and the app relaunched; restart Code Foundry to apply"
	case v1.UpdateState_UPDATE_STATE_FAILED:
		return "updating to " + t + " failed: " + st.GetFailureReason()
	}
	if st.GetLastCheckError() != "" {
		return "last check failed: " + st.GetLastCheckError()
	}
	if st.GetLastCheckedAt() == nil {
		return "not checked yet"
	}
	if note := olderStable(st); note != "" {
		return "up to date; " + note
	}
	return "up to date"
}

// olderStable explains an up-to-date status on the stable channel whose latest stable
// release is older than the running build (after a switch from tip): "stable v0.14.41
// is older than this build; the next stable release will move you". "" otherwise.
func olderStable(st *v1.UpdateStatus) string {
	latest := st.GetLatestVersion()
	if st.GetChannel() != string(update.ChannelStable) || !update.Newer(st.GetCurrentVersion(), latest) {
		return ""
	}
	return "stable " + latest + " is older than this build; the next stable release will move you"
}

// channelSuffix is " (tip channel)" for an enabled updater, "" otherwise.
func channelSuffix(st *v1.UpdateStatus) string {
	if !st.GetEnabled() || st.GetChannel() == "" {
		return ""
	}
	return " (" + st.GetChannel() + " channel)"
}

// ActiveThread reports whether a restart cuts s off, by the predicate archive and
// snooze confirm with (archiveInterrupts): Claude starting or running a turn, waiting on
// a permission request or question, background agents or shells running, or the turn
// that reports one that just ended. An idle thread loses nothing: a message starts it
// again.
func ActiveThread(s *v1.Thread) bool {
	why, _ := archiveInterrupts(s)
	return why != ""
}

// RestartCost is what a restart cuts off, summed over the threads (ActiveThread).
type RestartCost struct {
	// Threads is how many threads lose something.
	Threads int
	// MidTurn counts threads working or waiting on the user; Agents and Shells the
	// background runs and shells of running threads; Waking threads about to report
	// background work that just ended (and running none).
	MidTurn, Agents, Shells, Waking int
}

// RestartCostOf sums what a restart would cut off.
func RestartCostOf(threads []*v1.Thread) RestartCost {
	var c RestartCost
	for _, s := range threads {
		if !ActiveThread(s) {
			continue
		}
		c.Threads++
		agents, shells := int(s.GetBackgroundAgentsRunning()), int(s.GetBackgroundShellsRunning())
		c.Agents, c.Shells = c.Agents+agents, c.Shells+shells
		switch {
		case midTurn(s) != "":
			c.MidTurn++
		case agents+shells == 0 && s.GetBackgroundWakePending():
			c.Waking++
		}
	}
	return c
}

// String names what is cut off: "1 thread working or waiting on you and 2 background
// agents", "1 background shell", "1 thread about to report finished background work";
// "" for nothing.
func (c RestartCost) String() string {
	var parts []string
	if c.MidTurn > 0 {
		parts = append(parts, plural(c.MidTurn, "thread")+" working or waiting on you")
	}
	if w := backgroundWork(c.Agents, c.Shells); w != "" {
		parts = append(parts, w)
	}
	if c.Waking > 0 {
		parts = append(parts, plural(c.Waking, "thread")+" about to report finished background work")
	}
	switch len(parts) {
	case 0:
		return ""
	case 1:
		return parts[0]
	}
	return strings.Join(parts[:len(parts)-1], ", ") + " and " + parts[len(parts)-1]
}

// restartCost is RestartCostOf the daemon's threads; nothing when the thread service
// is unavailable.
func restartCost(ctx context.Context, s ThreadBackend) RestartCost {
	if s == nil {
		return RestartCost{}
	}
	res, err := s.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{}))
	if err != nil {
		return RestartCost{}
	}
	return RestartCostOf(res.Msg.GetThreads())
}

// restartConfirm is app.restart's confirmation ("Restart Code Foundry", "Install v0.2.0
// and restart Code Foundry"), naming what the restart cuts off.
func restartConfirm(what string, c RestartCost) string {
	if c.Threads == 0 {
		return what + "? " + keepHistory
	}
	return c.String() + " will be cut off. " + what + " anyway?"
}

// keepHistory is what a restart or a stop leaves of the threads.
const keepHistory = "Threads keep their history; a message starts each again."

// cutOffNote is what a card says a restart or a stop cuts off.
func cutOffNote(c RestartCost) string {
	if c.Threads == 0 {
		return keepHistory
	}
	return c.String() + " will be cut off. " + keepHistory
}

// sentences joins the sentences that are not empty.
func sentences(s ...string) string {
	return strings.Join(slices.DeleteFunc(s, func(x string) bool { return x == "" }), " ")
}

// cutOff is " (cuts off 1 thread working or waiting on you)" for a restart's result, ""
// for nothing.
func cutOff(c RestartCost) string {
	if c.Threads == 0 {
		return ""
	}
	return " (cuts off " + c.String() + ")"
}

// downloadedTarget is the version app.restart installs first: the target while the
// status is DOWNLOADED, else "".
func downloadedTarget(st *v1.UpdateStatus) string {
	if st.GetState() != v1.UpdateState_UPDATE_STATE_DOWNLOADED {
		return ""
	}
	return st.GetTargetVersion()
}

// restartWhat is app.restart's action for the confirm: "Install vX and restart Code
// Foundry" with a download pending, else "Restart Code Foundry".
func restartWhat(st *v1.UpdateStatus) string {
	if t := downloadedTarget(st); t != "" {
		return "Install " + t + " and restart Code Foundry"
	}
	return "Restart Code Foundry"
}

func plural(n int, word string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", word)
	}
	return fmt.Sprintf("%d %ss", n, word)
}

// stopConfirm is daemon.stop's confirmation, naming what the stop cuts off.
func stopConfirm(c RestartCost) string {
	if c.Threads == 0 {
		return "Stop the daemon? Threads keep their history. " + staysOff
	}
	return c.String() + " will be cut off. Stop the daemon anyway? " + staysOff
}

// staysOff is how a stopped daemon starts again.
const staysOff = "It stays off until `code-foundry daemon start`, or Start in the app, starts it."

// stopUnless is when the unsaved text that a stop ends is not lost.
const stopUnless = "unless a window that shows it stays open until the daemon starts again"

// RegisterApp registers app.status, app.open, app.restart, app.update, daemon.start and
// daemon.stop.
func RegisterApp(r *Registry, d AppDeps) error {
	if d.Daemon.Now == nil {
		d.Daemon.Now = time.Now
	}
	cmds := []Command{
		{
			Name:         "app.status",
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "App Status",
			Description:  "Show which version runs and whether there is a newer one, the daemon's process, and whether the user has the window in front.",
			Category:     "App",
			NoKeybinding: true,
			JSON:         reflect.TypeFor[pageapi.AppStatus](),
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				s, err := readOperation[pageapi.AppStatus](ctx, r, "app.status", nil)
				if err != nil {
					return Result{}, err
				}
				return Result{Message: formatAppStatus(s, updateStatus(ctx, d.Update), d.Daemon.Now().Sub(s.Daemon.StartedAt)), JSON: s}, nil
			},
		},
		{
			Name:         "app.open",
			NoPalette:    true,
			NoKeybinding: true,
			Title:        "Open Code Foundry",
			Description:  "Open the app's window, or bring it to the front.",
			Category:     "App",
			JSON:         NoJSON,
			Run: func(context.Context, Context, Args) (Result, error) {
				if d.OpenWindow == nil {
					return Result{}, errors.New("this daemon cannot open the app")
				}
				bin, err := d.OpenWindow()
				if err != nil {
					return Result{}, Failed(err)
				}
				return Result{Message: "opened " + bin}, nil
			},
		},
		{
			Name:     "app.restart",
			Title:    "Restart Code Foundry",
			Category: "App",
			Description: "Restart the daemon and relaunch the app so both run the installed version, installing a downloaded update first. " +
				"Threads keep their history and a message starts each again; a turn or background work running is cut off. " +
				"With --window, only the window closes and opens again, and the threads go on.",
			Args: []ArgSpec{{Name: "window", Type: Bool, Description: "Only the window: it closes and opens again, and threads go on. A downloaded update waits"}, askedUnsavedArg},
			Rows: []Row{{Args: map[string]string{"window": "true"}, Title: "Relaunch App",
				Description: "Quit and reopen the app window, picking up an installed update. Threads keep running in the daemon."}},
			DynamicTitle: func(Context) string {
				if t := downloadedTarget(updateStatus(context.Background(), d.Update)); t != "" {
					return "Install " + t + " and Restart"
				}
				return ""
			},
			JSON:         reflect.TypeFor[AppRestart](),
			Confirm:      restartConfirm("Restart Code Foundry", RestartCost{}),
			ConfirmLabel: "Restart",
			// The window alone cuts nothing off, so it asks nothing: the unsaved text it shows is the
			// daemon's, and stays.
			ConfirmIf: func(_ context.Context, _ Context, a Args) bool { return !a.Bool("window") },
			DynamicConfirmLabel: func(ctx context.Context, _ Context, _ Args) string {
				if downloadedTarget(updateStatus(ctx, d.Update)) != "" {
					return "Install and restart"
				}
				return ""
			},
			DynamicConfirm: func(ctx context.Context, _ Context, _ Args) string {
				return d.unsavedNote("") + restartConfirm(restartWhat(updateStatus(ctx, d.Update)), restartCost(ctx, d.Thread))
			},
			BindConfirm: askedUnsavedArg.Name,
			ConfirmBind: d.bindUnsaved,
			// The card says the deed, and what it costs under it.
			CardQuestion: func(ctx context.Context, _ Context, _ Args) (string, string) {
				return restartWhat(updateStatus(ctx, d.Update)) + "?", sentences(d.unsavedCard(""), cutOffNote(restartCost(ctx, d.Thread)))
			},
			SpeaksForUser: true,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if d.unsavedSinceAsked(a) {
					return Result{}, errAskedAgain
				}
				if a.Bool("window") {
					n, err := d.Update.Relaunch(ctx)
					if err != nil {
						return Result{}, err
					}
					if n == 0 {
						return Result{Message: "no app window is connected; open it with `code-foundry app open`", JSON: AppRestart{}}, nil
					}
					return Result{Message: "relaunching the app", JSON: AppRestart{Windows: n}}, nil
				}
				if d.Restart == nil {
					return Result{}, errors.New("this daemon cannot restart itself")
				}
				// A download still running is cut off (an earlier one staged stays) and the
				// restarted daemon downloads again at its first check: checks download by
				// themselves, so refusing would block restarts for as long as a download takes.
				st := updateStatus(ctx, d.Update)
				// Install the download now, while both processes are about to go down
				// together: the window relaunched below and the daemon started after this
				// one exits run the same new version. A failed install restarts nothing.
				installed := downloadedTarget(st)
				if installed != "" {
					if _, err := d.Update.Install(ctx); err != nil {
						return Result{}, fmt.Errorf("install %s: %w", installed, err)
					}
				}
				n := restartCost(ctx, d.Thread)
				// Announce before stopping, so GUIs hear it while the daemon is still up;
				// each relaunches once its Watch stream ends.
				notified, err := d.Update.RequestRestart(ctx)
				if err != nil {
					return Result{}, fmt.Errorf("notify the app: %w", err)
				}
				d.Restart()
				msg := "restarting Code Foundry" + cutOff(n) + "; the app relaunches once the daemon has stopped"
				if notified == 0 {
					msg = "restarting the daemon" + cutOff(n) + "; no app window is connected (open it with `code-foundry app open`)"
				}
				if installed != "" {
					msg = "installed " + installed + "; " + msg
				}
				return Result{Message: msg, JSON: AppRestart{ThreadsInterrupted: n.Threads, Windows: notified, Installed: installed}}, nil
			},
		},
		{
			Name:  "app.update",
			Title: "Check for Updates",
			Description: "Ask GitHub for the latest release now and download it in the background if it is newer (the daemon also checks every hour). " +
				"Nothing changes on disk until `app.restart` installs it; until then the app and daemon keep running the current version.",
			Category: "App",
			JSON:     reflect.TypeFor[pageapi.UpdateStatus](),
			DynamicTitle: func(Context) string {
				if st := updateStatus(context.Background(), d.Update); installable(st) {
					return "Download " + st.GetTargetVersion()
				}
				return ""
			},
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				st := updateStatus(ctx, d.Update)
				// An update that was found and not downloaded, or whose download failed, is
				// downloaded at once: what to download is known.
				if !installable(st) {
					res, err := d.Update.Check(ctx, connect.NewRequest(&v1.CheckForUpdateRequest{}))
					if err != nil {
						return Result{}, err
					}
					st = res.Msg.GetStatus()
				}
				var msg string
				switch {
				case installable(st):
					res, err := d.Update.Download(ctx, connect.NewRequest(&v1.DownloadUpdateRequest{}))
					if err != nil {
						return Result{}, err
					}
					msg = "downloading " + res.Msg.GetStatus().GetTargetVersion()
				case st.GetState() == v1.UpdateState_UPDATE_STATE_IDLE:
					msg = "Code Foundry " + st.GetCurrentVersion() + " is up to date"
					if note := olderStable(st); note != "" {
						msg += "; " + note
					}
				default:
					msg = UpdateSummary(st)
				}
				return changed(ctx, r, Result{Message: msg + channelSuffix(st)}, "app.status", nil, updateOf), nil
			},
		},
		{
			Name:         "daemon.start",
			NoPalette:    true,
			NoKeybinding: true,
			Title:        "Start Daemon",
			Description:  "Start the daemon, also one that daemon.stop left off. The CLI does it itself, and the app's window has a Start button: a daemon that answers runs already.",
			Category:     "Daemon",
			JSON:         reflect.TypeFor[DaemonStarted](),
			Run: func(context.Context, Context, Args) (Result, error) {
				return Result{Message: fmt.Sprintf("the daemon runs already (pid %d)", d.Daemon.PID), JSON: DaemonStarted{PID: d.Daemon.PID}}, nil
			},
		},
		{
			Name:  "daemon.stop",
			Title: "Stop Daemon",
			Description: "Stop the daemon and leave it off: no client starts it by itself, the app's window neither, until `code-foundry daemon start` or the window's Start. " +
				"Threads keep their history; a turn or background work running is cut off.",
			Category:     "Daemon",
			JSON:         reflect.TypeFor[DaemonStopped](),
			Args:         []ArgSpec{askedUnsavedArg},
			Confirm:      stopConfirm(RestartCost{}),
			ConfirmLabel: "Stop",
			DynamicConfirm: func(ctx context.Context, _ Context, _ Args) string {
				return d.unsavedNote(stopUnless) + stopConfirm(restartCost(ctx, d.Thread))
			},
			BindConfirm: askedUnsavedArg.Name,
			ConfirmBind: d.bindUnsaved,
			// The card says the deed, and what it costs under it.
			CardQuestion: func(ctx context.Context, _ Context, _ Args) (string, string) {
				return "Stop the daemon?", sentences(d.unsavedCard(stopUnless), cutOffNote(restartCost(ctx, d.Thread)), staysOff)
			},
			SpeaksForUser: true,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if d.unsavedSinceAsked(a) {
					return Result{}, errAskedAgain
				}
				if d.Stop == nil {
					return Result{}, errors.New("this daemon cannot stop itself")
				}
				n := restartCost(ctx, d.Thread)
				if err := d.Stop(); err != nil {
					return Result{}, err
				}
				return Result{
					Message: "stopping the daemon" + cutOff(n) + "; it stays off until `code-foundry daemon start` starts it",
					JSON:    DaemonStopped{ThreadsInterrupted: n.Threads},
				}, nil
			},
		},
	}
	// The window and the daemon's own process are there without the updater.
	for i, c := range cmds {
		if c.Name != "app.open" && strings.HasPrefix(c.Name, "app.") {
			cmds[i] = needs(d.Update, c)[0]
		}
	}
	return r.RegisterAll(cmds...)
}

// formatAppStatus is app.status's text: the version and the update, the daemon, the window,
// the network.
//
//	Code Foundry v0.31.0 (1a2b3c4d5e6f) go1.26.0; up to date (stable channel)
//	daemon: pid 123, up 2h3m0s, home /Users/me/.code-foundry
//	window: foreground+attended (the user is looking at the app), 1 open
//	network: online
func formatAppStatus(s pageapi.AppStatus, st *v1.UpdateStatus, up time.Duration) string {
	v := "Code Foundry " + s.Version
	if s.Commit != "" {
		v += " (" + version.Info{Commit: s.Commit}.ShortCommit() + ")"
	}
	kind := map[pageapi.AppWindowState]presence.Kind{"background": presence.Background, "foreground": presence.Foreground}[s.Window.State]
	pres := presence.State{Kind: kind, Attended: s.Window.Attended}
	what := presenceWords[kind]
	if pres.Attended {
		what = "the user is looking at the app"
	}
	return fmt.Sprintf("%s %s; %s%s\ndaemon: pid %d, up %s, home %s\nwindow: %s (%s), %d open\nnetwork: %s",
		v, s.GoVersion, UpdateSummary(st), channelSuffix(st), s.Daemon.PID, up.Round(time.Second), s.Daemon.Home, pres, what, s.Window.Windows,
		cmp.Or(string(s.Network), "unknown"))
}
