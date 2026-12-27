package main

import (
	"fmt"
	"log/slog"
	"maps"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/alexwaumann/code-foundry/internal/version"
)

// EventCheckForUpdates is emitted to the frontend by the "Check for Updates…" menu item.
const EventCheckForUpdates = "app:check-for-updates"

// AppInfo is what the frontend knows about the window shell itself.
type AppInfo struct {
	// Version is this GUI binary's version (same ldflag as the daemon's).
	Version      string   `json:"version"`
	MenuCommands []string `json:"menuCommands"`
}

// AppService is bound to the frontend: the GUI's own version, relaunching itself, the
// native folder picker (pickdir.go), the file picker (filedrop.go), the Dock badge,
// bounce and alert sound (notify.go), and the window background (windowbg.go).
// Updates are installed by the daemon; the host only quits and reopens the window.
type AppService struct {
	log  *slog.Logger
	menu commandItems
	// window is the main window, set by main after it is created (for SetZoom).
	window *application.WebviewWindow
	// badge holds the Dock badge until the app has finished launching (dockLaunched).
	badge *dockBadge
	// bgPath is where SetWindowBackground keeps the colours for the next launch.
	bgPath string
	// bgMu guards bgSaved, the state last written to bgPath.
	bgMu    sync.Mutex
	bgSaved WindowBackground
	// zoomPath is where SetZoom keeps the zoom for the next launch.
	zoomPath string
	// zoomMu guards zoomSaved, the percent last written to zoomPath.
	zoomMu    sync.Mutex
	zoomSaved int
	// paste asks the window whether it takes a paste (windowpaste.go). Set by main.
	paste *windowPaste
	// quit asks the window before the app quits (quit.go), and front brings the window to the
	// front for its question, out of the menu bar too. Set by main.
	quit  *quitGate
	front func()
}

// NewAppService returns an AppService that keeps the window background in bgPath and the
// window zoom in zoomPath.
func NewAppService(log *slog.Logger, bgPath, zoomPath string) *AppService {
	return &AppService{
		log: log, menu: make(commandItems), badge: &dockBadge{apply: setDockBadgeLabel},
		bgPath: bgPath, bgSaved: loadWindowBackground(bgPath),
		zoomPath: zoomPath, zoomSaved: loadWindowZoom(zoomPath),
	}
}

// TakesPaste is the window's answer to EventTakePaste.
func (a *AppService) TakesPaste(takes bool) { a.paste.answered(takes) }

// SetQuitAsks says whether the window has unsaved text that only it or a page has: while it
// does, a quit asks the window first (quit.go). held says whether the daemon holds unsaved
// text: while it does, a log out, a restart or a shutdown asks too.
func (a *AppService) SetQuitAsks(asks, held bool) { a.quit.setAsks(asks, held) }

// QuitHeard says that EventQuit reached the window, whose answer may then take a question's time.
func (a *AppService) QuitHeard() { a.quit.heard() }

// QuitFront brings the window to the front for its question about quitting, also when the menu
// bar keeps it hidden. The quit then waits for the user's answer, however long it takes. False,
// and the window stays where it is, when no question is out: the quit went, or was called off
// while the window took too long to come to it, and the window asks nothing.
func (a *AppService) QuitFront() bool {
	if !a.quit.questioned() {
		return false
	}
	a.front()
	return true
}

// QuitStillAsking says, every second while the window's question about a quit is on screen,
// that it can still answer: a held log out stops waiting for a window that stopped saying so.
func (a *AppService) QuitStillAsking() { a.quit.stillAsking() }

// QuitAnswered is the window's answer to EventQuit: true quits the app, false keeps it.
func (a *AppService) QuitAnswered(quit bool) { a.quit.answered(quit) }

// SetWindowBackground paints the window behind the page in the active theme's sheet and
// saves both themes' sheets and the scheme, so the next launch opens in the right colour
// before the page loads. The frontend calls it on start and on every theme, scheme or
// macOS appearance change (lib/theme.ts).
func (s *AppService) SetWindowBackground(bg WindowBackground) error {
	if err := bg.validate(); err != nil {
		return fmt.Errorf("set window background: %w", err)
	}
	c, _ := parseHexColour(bg.colour(systemIsDark()))
	if s.window != nil {
		s.window.SetBackgroundColour(c)
	}
	s.bgMu.Lock()
	defer s.bgMu.Unlock()
	saved := bg
	saved.Active = ""
	if saved == s.bgSaved || s.bgPath == "" {
		return nil
	}
	if err := saveWindowBackground(s.bgPath, saved); err != nil {
		return err
	}
	s.bgSaved = saved
	return nil
}

// SetBadge shows count on the Dock icon: no badge for 0, "99+" above 99. The frontend
// calls it with the number of threads that need attention whenever that changes
// (stores/dockAlerts.ts). Before the app has finished launching the badge is held and
// applied then.
func (s *AppService) SetBadge(count int) {
	s.badge.set(badgeLabel(count))
}

// Bounce bounces the Dock icon once. macOS ignores it while Code Foundry is the active
// app. The frontend decides when (a thread started needing attention, outside the alert
// cooldown).
func (s *AppService) Bounce() {
	s.log.Info("dock bounce")
	bounceDock()
}

// PlaySound plays the alert sound at volume percent of the Mac's output volume (clamped
// to 0–100; 0 plays nothing). Returns at once; a sound still playing restarts. The
// frontend calls it for an alert with notifications.sound on (stores/dockAlerts.ts) and
// for the settings page's Play button (stores/intents.ts).
func (s *AppService) PlaySound(volume int) {
	v := clampVolume(volume)
	if v == 0 {
		return
	}
	s.log.Info("alert sound", "volume", v)
	playAlertSound(float64(v) / 100)
}

// dockLaunched applies a badge set before the app finished launching. Called from the
// ApplicationDidFinishLaunching handler (icon.go), after the icon is set.
func (s *AppService) dockLaunched() {
	s.badge.didLaunch()
}

// Info returns the GUI's version.
func (s *AppService) Info() AppInfo {
	return AppInfo{Version: version.Version, MenuCommands: slices.Sorted(maps.Keys(s.menu))}
}

// SetZoom zooms the window to percent (appearance.zoom): the webview's own page zoom, so
// the page lays out again at the new size in one coordinate system, as a browser's zoom
// does. The native traffic lights are outside the page; the host keeps them centred on the
// zoomed title band (trafficlights_darwin.go). The value is saved for the next launch
// (windowzoom.go). The frontend calls it on start and after each change.
func (s *AppService) SetZoom(percent int) error {
	if percent < windowZoomMin || percent > windowZoomMax {
		return fmt.Errorf("set zoom: %d%% out of range", percent)
	}
	s.applyZoom(percent)
	s.zoomMu.Lock()
	defer s.zoomMu.Unlock()
	if percent == s.zoomSaved || s.zoomPath == "" {
		return nil
	}
	if err := saveWindowZoom(s.zoomPath, percent); err != nil {
		return err
	}
	s.zoomSaved = percent
	return nil
}

// restoreZoom applies the last launch's zoom. main calls it once the page has loaded and
// before the window shows, so the window never opens at 100% and then jumps. (Wails 3.1.0
// ignores WebviewWindowOptions.Zoom, so the window cannot be created with it.)
func (s *AppService) restoreZoom() {
	s.zoomMu.Lock()
	percent := s.zoomSaved
	s.zoomMu.Unlock()
	s.applyZoom(percent)
}

func (s *AppService) applyZoom(percent int) {
	if s.window == nil {
		return
	}
	s.window.SetZoom(float64(percent) / 100)
	positionWindowButtons(s.window.NativeWindow(), percent)
}

// relaunch quits the app and starts this executable again once this process has
// exited, so the new process runs whatever is on disk at this path now (an installed
// update swaps the app directory in place). It keeps the environment (CODE_FOUNDRY_HOME,
// CODE_FOUNDRY_BIN, the adopted PATH, ...). Threads are unaffected: they live in the
// daemon. The window hands in what only it has first, and asks nothing (quit.go).
func (s *AppService) relaunch() {
	s.log.Info("relaunch requested")
	s.quit.relaunchWith(s.startRelaunch)
}

// startRelaunch starts what starts the app again once this process has gone.
func (s *AppService) startRelaunch() error {
	// On darwin os.Executable is the path this process was started from, not wherever
	// its (since replaced) file has moved to.
	exe, err := os.Executable()
	if err != nil {
		s.log.Error("relaunch", "err", err)
		return fmt.Errorf("relaunch: %w", err)
	}
	script := relaunchCommand(os.Getpid(), exe)
	// Detached, stdio on /dev/null: the shell outlives this process.
	cmd := exec.Command("/bin/sh", "-c", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		s.log.Error("relaunch", "err", err)
		return fmt.Errorf("relaunch: %w", err)
	}
	go func() { _ = cmd.Wait() }()
	s.log.Info("relaunching", "cmd", script)
	return nil
}

// relaunchCommand is a shell script that waits for pid to exit, then executes exe (two
// windows never run at once).
func relaunchCommand(pid int, exe string) string {
	return "while kill -0 " + strconv.Itoa(pid) + " 2>/dev/null; do sleep 0.1; done; exec " + shellQuote(exe)
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// Keep the stock Edit and Window menus, but leave cmd+w (Close Tab), cmd+r
// (Rename Tab), cmd+shift+r (automatic naming) and page zoom to the window.
// Stock File and View would also bind Close Window, Reload and native zoom.
// Only the native roles own accelerators (command.ReservedChords).
func appMenu(app *application.App, items commandItems) *application.Menu {
	run := runInWindow(app)
	menu := application.NewMenu()
	m := menu.AddSubmenu("Code Foundry")
	// Its panel shows a folder for an icon: AppKit takes the one Finder shows for the
	// executable's place, and there is no .app bundle.
	m.AddRole(application.About)
	m.Add("Check for Updates…").OnClick(func(*application.Context) {
		app.Event.Emit(EventCheckForUpdates)
	})
	m.AddSeparator()
	items.add(m, [][]menuCommand{{settingsItem}}, run)
	m.AddSeparator()
	m.AddRole(application.ServicesMenu)
	m.AddSeparator()
	m.AddRole(application.Hide)
	m.AddRole(application.HideOthers)
	m.AddRole(application.UnHide)
	m.AddSeparator()
	m.AddRole(application.Quit)
	file := menu.AddSubmenu("File")
	items.add(file, fileMenu, run)
	file.AddSeparator()
	file.Add("Close Window").OnClick(func(*application.Context) {
		if w := app.Window.Current(); w != nil {
			w.Close()
		}
	})
	menu.AddRole(application.EditMenu)
	view := menu.AddSubmenu("View")
	items.add(view, viewMenu, run)
	view.AddRole(application.ToggleFullscreen)
	view.AddRole(application.OpenDevTools) // nil, so skipped, in production builds
	items.add(menu.AddSubmenu("Thread"), threadMenu, run)
	items.add(menu.AddSubmenu("Terminal"), terminalMenu, run)
	menu.AddRole(application.WindowMenu)
	help := menu.AddSubmenu("Help")
	items.add(help, helpMenu, run)
	help.AddSeparator()
	help.Add("Report an Issue…").OnClick(func(*application.Context) {
		if err := app.Browser.OpenURL(reportIssueURL); err != nil {
			app.Logger.Error("open issue page", "err", err)
		}
	})
	return menu
}
