// Command gui is the Wails v3 window shell for code-foundry. It is deliberately thin:
// it opens a window, makes sure the daemon is running, and hands the frontend the
// daemon's loopback address and token. The frontend talks to the daemon directly over
// Connect-Web; no business logic lives here.
package main

import (
	"context"
	"embed"
	"fmt"
	"log/slog"
	"os"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/version"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	// `"Code Foundry" --version` prints the build's version without opening a window
	// (scripts/package.sh checks it against the CLI's and VERSION).
	if len(os.Args) == 2 && os.Args[1] == "--version" {
		fmt.Println("Code Foundry " + version.Version)
		return
	}
	// The GUI takes no other arguments. Refusing them is what stops a misconfigured
	// CODE_FOUNDRY_BIN (pointed at this app) from opening a window per `daemon` spawn.
	if len(os.Args) > 1 {
		fmt.Fprintf(os.Stderr, "Code Foundry: unexpected argument %q; this is the GUI, not the code-foundry CLI\n", os.Args[1])
		os.Exit(2)
	}
	log := slog.New(slog.NewTextHandler(os.Stderr, nil))
	// Started from a terminal, run again as its own responsible process, so macOS asks
	// for the microphone in Code Foundry's name (responsible_darwin.go).
	if respawnDisclaimed(log) {
		return
	}
	p, err := paths.Resolve()
	if err != nil {
		log.Error("resolve config home", "err", err)
		os.Exit(1)
	}
	// Launched from Finder or the Dock, stderr goes nowhere: slog's lines and a Go crash's
	// goroutine dump were lost, and both are what a report needs (guilog.go).
	keepStderr(p.GUILog(), log)
	// Before anything spawns the daemon: give it the user's PATH (Finder launches get
	// launchd's minimal one) and point it and its threads at the CLI installed next to this executable.
	adoptLoginShellPath(log)
	exportDaemonBinary(log)
	// Before any window exists: a home that is not the default one must never open the
	// default home's web storage (webstorage.go).
	if err := isolateWebStorage(p, log); err != nil {
		log.Error("web storage of this home", "err", err)
		os.Exit(1)
	}

	daemonService := NewDaemonService(p, log)
	appService := NewAppService(log, p.WindowBackground(), p.WindowZoom())
	overlayService := NewOverlayService(log)
	shotService := NewShotService(log)
	recent := &recentDictations{}
	pickerService := NewPickerService(recent, log)
	// Set below, before the app runs, which is when a second launch can first be heard.
	var bar *menuBar
	// Set below, before the app runs, which is when a quit can first come.
	var quits *quitGate
	app := application.New(application.Options{
		Name:        "Code Foundry",
		Description: "Supervise fleets of Claude Code threads",
		Icon:        appIcon,
		Services: []application.Service{
			application.NewService(daemonService),
			application.NewService(appService),
			application.NewService(overlayService),
			application.NewService(shotService),
			application.NewService(pickerService),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
		// A quit asks the window first while it has unsaved text of its own (quit.go).
		ShouldQuit: func() bool { return quits == nil || quits.shouldQuit() },
		// One GUI per home: two would mean two listeners and a double paste. A second launch
		// shows this one's window and exits, inside New, before anything else has started.
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: singleInstanceID(p.Home()),
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				log.Info("a second launch: showing the window")
				bar.open()
			},
		},
	})

	app.Menu.Set(appMenu(app, appService.menu))
	installDockIcon(app, appService.dockLaunched)

	// Hidden-inset title bar: the traffic lights float over the web content (centred on
	// y=26 in the 52pt title band, TITLE_BAND_HEIGHT in
	// frontend/src/components/window/titleBand.ts). The top bar fills that band and drags
	// the window through the Wails runtime (`--wails-draggable: drag`), so its buttons
	// still click. The title stays
	// set for Mission Control and the app switcher even though the bar no longer shows it.
	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title: "Code Foundry",
		// Replaced before the window shows by the last frame, or a share of the screen on
		// a first launch (applyWindowFrame); Wails has no screen sizes before launch.
		Width:     1440,
		Height:    900,
		MinWidth:  windowMinWidth,
		MinHeight: windowMinHeight,
		// The last theme's sheet (--sheet; windowbg.go), so launch does not flash a
		// different colour before the page paints. SetWindowBackground keeps it current.
		BackgroundColour: launchBackgroundColour(p.WindowBackground(), systemIsDark()),
		URL:              "/",
		// Shown below, once the webview stops painting its own background.
		Hidden: true,
		// A native overlay takes file drags from the OS and hands the paths of a drop on a
		// `data-file-drop-target` element to the page (filedrop.go; WebKit never exposes a
		// dropped File's path).
		EnableFileDrop: true,
		Mac: application.MacWindow{
			TitleBar: application.MacTitleBarHiddenInset,
			// No native drag band. A native band drags on any mouse-down in it, before the
			// page sees the click, so it would swallow the header buttons now in the band.
			InvisibleTitleBarHeight: 0,
			// The file viewer's video player puts itself in full screen with the Fullscreen API
			// (plugins/bundled/file-viewer/src/kinds/media.tsx); WKWebView refuses it unless this is on.
			WebviewPreferences: application.MacWebviewPreferences{FullscreenEnabled: application.Enabled},
		},
	})
	appService.window = window
	appService.paste = &windowPaste{emit: func() { window.EmitEvent(EventTakePaste) }, wait: windowPasteWait}
	addDrive(app, window, log)
	// With dictation.anywhere on, closing the window leaves the app in the menu bar (menubar.go).
	bar = installMenuBar(app, window, appService, log)
	quits = &quitGate{emit: func(q quitQuestion) { window.EmitEvent(EventQuit, q) }, quit: app.Quit, wait: quitHeardWait, answerWait: quitAnswerWait, endsWait: quitEndsWait, aliveWait: quitAliveWait, reason: quitReason}
	// A log out, a restart or a shutdown waits for the window while there is unsaved text
	// (terminate_darwin.go).
	if err := installTerminate(quits); err != nil {
		log.Error("a log out will not wait for unsaved text", "err", err)
	}
	appService.quit, appService.front = quits, bar.open
	// Otherwise closing the window quits the app, and asks as a quit does; after the menu bar's
	// hook, as a window it keeps does not quit.
	window.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if !quits.shouldQuit() {
			e.Cancel()
		}
	})
	app.OnShutdown(quits.shuttingDown)
	forwardFileDrops(window)
	// The mouse's side buttons step back and forward like a browser's (mousebuttons.go).
	forwardMouseButtons(window)
	// Wails shows a window once its page has loaded (WebViewDidFinishNavigation), but
	// WebKit composites the page a moment later; until then an opaque webview shows its
	// empty-page colour (#1e1e1e in dark mode) instead of BackgroundColour. So the
	// window starts hidden and is shown here, with the webview's background cleared.
	var shown sync.Once
	// Nothing navigates the window away from the app (navguard.go): guarded once its page
	// has loaded, at that page's origin. A web page goes to the browser instead.
	setNavGuard(log, app.Browser.OpenURL)
	window.OnWindowEvent(events.Mac.WebViewDidFinishNavigation, func(*application.WindowEvent) {
		shown.Do(func() {
			application.InvokeSync(func() {
				clearWebViewBackground(window.NativeWindow())
				guardNavigation(window.NativeWindow(), "main", log)
				if !installPageViews(window.NativeWindow()) {
					log.Warn("dedicated HTML views unavailable")
				}
			})
			applyWindowFrame(window, app, p.WindowFrame(), log)
			// The last zoom, while the window is still hidden (windowzoom.go).
			appService.restoreZoom()
			window.Show()
			watchWindowFrame(window, app, p.WindowFrame(), log)
		})
	})

	// `app.restart --window` (e.g. after an update is installed) reaches the host directly.
	watchCtx, stopWatch := context.WithCancel(context.Background())
	defer stopWatch()
	go watchRelaunch(watchCtx, daemonService.connect, log, appService.relaunch)
	// The host is the daemon's microphone for dictation (dictation.go), and shows the
	// overlay for a session started outside the app (overlay.go). The setting makes the
	// panel ahead of the first session, so its page has loaded by then.
	overlayPanel := newOverlayWindow(app, log)
	overlayService.panel = overlayPanel
	anywhere := func(on bool) {
		bar.setAnywhere(on)
		if on {
			overlayPanel.prepare()
		}
	}
	// The hold key (hold.go): held in any app, it starts and ends a session.
	// Other audio (duck.go): after application.New, so a second launch has ended and only this
	// process can be lowering. Starting it puts back what a crash left low; quitting, or a
	// signal, restores at once.
	duck := newDucker(coreAudio{}, p.LoweredAudio(), log)
	duck.start()
	app.OnShutdown(duck.close)
	hold := newMacHoldService(log, duck)
	hold.recent, hold.composers = recent, newComposerDictations(watchCtx, recent, log)
	hold.beforePaste = func() { pickerService.close() }
	go hold.run(watchCtx)
	// The recent dictations (recent.go): the chord that pastes the newest again, and the picker.
	pasteLast := &pasteLastService{
		log: log, recent: recent, hold: hold, picker: pickerService, keys: macHotKeys{}, selfPID: os.Getpid(),
		frontmost: macHoldOS{}.frontmost, windowTakes: appService.paste.ask,
	}
	pasteLast.init()
	pickerService.panel = newPickerWindow(app, func() { pickerService.close() }, log)
	pickerService.frontmost, pickerService.paste = pasteLast.frontmost, pasteLast.pasteInto
	pickerService.copyText, pickerService.caller = copyToClipboard, callingWindow
	pickerService.chord = func() string { return pasteLast.snap.Load().GetPasteLastChord() }
	recent.onChange(pickerService.changed)
	for _, turn := range []events.ApplicationEventType{events.Mac.ApplicationDidBecomeActive, events.Mac.ApplicationDidResignActive} {
		// Read afresh: two of these close together may be heard in either order.
		app.Event.OnApplicationEvent(turn, func(*application.ApplicationEvent) { pasteLast.setActive(appIsActive()) })
	}
	go pasteLast.run(watchCtx)
	// What the menu bar item's menu holds, top to bottom (menubar_items.go).
	openURL := func(url string) {
		if err := app.Browser.OpenURL(url); err != nil {
			log.Warn("open a link of the menu bar", "err", err)
		}
	}
	dictation := newDictationMenu(hold, pasteLast, newHostCommands(daemonService.endpoint, log), bar.open, openURL)
	theBarMenu.Store(&barMenu{
		sections: append(dictation.sections(), appSection(bar.open, app.Quit)),
		shown:    func(open bool) { hold.menuShown(open, tapClock()) },
	})
	// The commands that only this process can carry out (hostintents.go).
	go watchHostIntents(watchCtx, daemonService.connect, hostIntents{
		viewDictationAllow:     askAccessibility,
		viewDictationPasteLast: func() { go pasteLast.pasteLast() },
		viewDictationRecent:    func() { go pasteLast.openPicker() },
		viewDictationPause:     func() { go dictation.pause(true) },
		viewDictationResume:    func() { go dictation.pause(false) },
	}, log)
	// The input devices (inputs.go): the settings row follows them.
	inputs := newInputReporter(&coreAudioInputs{}, p.InputNames(), log)
	go inputs.run(watchCtx)
	go watchDictation(watchCtx, daemonService.connect, daemonService.endpoint, newAVMicrophone(log), anywhere, overlayService, dictationObservers{hold.composers, hold, pasteLast}, inputs, log)
	// The host draws `plugin check --shot` for the daemon in a window never on a display
	// (shot.go). Stopped as the app starts quitting, before its windows go.
	shotService.panel = newShotWindow(app, log)
	shotService.publish = publishShot(daemonService.connect)
	shotCtx, stopShots := context.WithCancel(watchCtx)
	app.OnShutdown(stopShots)
	go shotService.run(shotCtx)
	go watchShots(shotCtx, daemonService.connect, shotService, log)

	if err := app.Run(); err != nil {
		log.Error("wails app", "err", err)
		os.Exit(1)
	}
}
