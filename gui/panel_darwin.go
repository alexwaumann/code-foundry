package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework WebKit
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

extern WKWebView* cfShotWebView(NSView* view);

// cfPanelClickedAway is Go's (panel_export_darwin.go).
extern void cfPanelClickedAway(void);

typedef struct {
	double x, y, width, height;
} cfPanelRect;

typedef struct {
	cfPanelRect frame, visible;
	double safeTop;
} cfPanelScreen;

static cfPanelRect cfPanelRectOf(NSRect r) {
	return (cfPanelRect){r.origin.x, r.origin.y, r.size.width, r.size.height};
}

// Writes up to max screens, the primary first, and the pointer; returns how many.
// Main thread only.
static int cfPanelMetrics(cfPanelScreen* out, int max, double* pointerX, double* pointerY) {
	NSPoint p = [NSEvent mouseLocation];
	*pointerX = p.x;
	*pointerY = p.y;
	int n = 0;
	for (NSScreen* s in [NSScreen screens]) {
		if (n == max) break;
		out[n].frame = cfPanelRectOf(s.frame);
		out[n].visible = cfPanelRectOf(s.visibleFrame);
		out[n].safeTop = s.safeAreaInsets.top;
		n++;
	}
	return n;
}

// What Wails has no option for. A panel hides when its app deactivates by default, and
// this app is rarely the active one here. canHide: it still shows while the app is hidden
// (⌘H). Out of the Window menu and the Dock's window list, and no fade from AppKit: the
// page does its own. Main thread only.
static void cfPanelConfigure(void* nsWindow) {
	NSPanel* w = (__bridge NSPanel*)nsWindow;
	w.hidesOnDeactivate = NO;
	w.canHide = NO;
	w.excludedFromWindowsMenu = YES;
	w.animationBehavior = NSWindowAnimationBehaviorNone;
	w.movableByWindowBackground = NO;
}

// Main thread only.
static void cfPanelPlace(void* nsWindow, double x, double y, double width, double height) {
	NSWindow* w = (__bridge NSWindow*)nsWindow;
	[w setFrame:NSMakeRect(x, y, width, height) display:NO];
}

// cfPanelTakeKeys gives the panel the keyboard. Its style is non-activating, so the app in
// front stays the active one. Main thread only.
//
// A click in another app closes it. That one may be the app in front, whose window then has the
// keyboard already as far as AppKit is concerned, so the clicks are watched too: a global monitor
// hears the mouse in other apps, and needs no grant.
static id cfPanelClicks;

static void cfPanelTakeKeys(void* nsWindow) {
	NSWindow* w = (__bridge NSWindow*)nsWindow;
	if (cfPanelClicks == nil) {
		NSEventMask any = NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown | NSEventMaskOtherMouseDown;
		cfPanelClicks = [[NSEvent addGlobalMonitorForEventsMatchingMask:any handler:^(NSEvent* event) { cfPanelClickedAway(); }] retain];
	}
	[w makeKeyWindow];
	WKWebView* view = cfShotWebView(w.contentView);
	if (view != nil) [w makeFirstResponder:view];
}

// cfPanelGiveKeys gives the keyboard back to our own window, if the panel still has it: a click
// elsewhere has already moved it. Another app in front has it back by itself once the panel is
// out. Main thread only.
static void cfPanelGiveKeys(void* nsWindow) {
	NSWindow* w = (__bridge NSWindow*)nsWindow;
	if (cfPanelClicks != nil) {
		[NSEvent removeMonitor:cfPanelClicks];
		[cfPanelClicks release];
		cfPanelClicks = nil;
	}
	if ([NSApp isActive] && [w isKeyWindow]) [[NSApp mainWindow] makeKeyWindow];
}
*/
import "C"

import (
	"log/slog"
	"sync"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// panelMaxScreens bounds the screens read; past it the pointer's screen may be missed
// and the panel lands on the primary.
const panelMaxScreens = 16

// panelBehavior: on every Space and over full-screen apps; out of Mission Control
// (Transient) and of ⌘` (IgnoresCycle).
const panelBehavior = application.MacWindowCollectionBehaviorCanJoinAllSpaces |
	application.MacWindowCollectionBehaviorFullScreenAuxiliary |
	application.MacWindowCollectionBehaviorTransient |
	application.MacWindowCollectionBehaviorIgnoresCycle

// panelOptions is how one panel differs from another.
type panelOptions struct {
	// name is the window's, title its accessibility title, page its document.
	name, title, page string
	width, height     float64
	// place is its frame on the screen with the pointer.
	place func(panelScreen) panelRect
	// keyboard: it takes the keyboard and the mouse while it shows, and left is called when
	// something else takes the keyboard, such as a click outside it. Without it the mouse goes
	// through the panel.
	keyboard bool
	left     func()
}

// panelWindow is one panel. It is created on first use and then kept, hidden, for the app's
// life.
type panelWindow struct {
	app    *application.App
	log    *slog.Logger
	opts   panelOptions
	window *application.WebviewWindow

	mu sync.Mutex
	// loaded: the page has loaded and the webview's background is cleared. Until then the
	// panel would show as an opaque rectangle.
	loaded bool
	// waiting: a show arrived before that; the load finishes it.
	waiting bool
}

// panelLeft is the left of the panel that has the keyboard: only one does.
var panelLeft atomic.Pointer[func()]

func newPanelWindow(app *application.App, log *slog.Logger, opts panelOptions) *panelWindow {
	return &panelWindow{app: app, log: log, opts: opts}
}

// prepare creates the panel, hidden, once.
func (p *panelWindow) prepare() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.window != nil {
		return
	}
	p.window = p.app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:                       p.opts.name,
		Title:                      p.opts.title,
		Width:                      int(p.opts.width),
		Height:                     int(p.opts.height),
		URL:                        p.opts.page,
		Hidden:                     true,
		Frameless:                  true,
		DisableResize:              true,
		IgnoreMouseEvents:          !p.opts.keyboard,
		BackgroundType:             application.BackgroundTypeTransparent,
		DefaultContextMenuDisabled: true,
		Mac: application.MacWindow{
			// Square: a true borderless window. AppKit keeps a titled one out of the menu
			// bar, and the overlay's transparent margin reaches into it.
			CornerType:         application.MacWindowCornerTypeSquare,
			Backdrop:           application.MacBackdropTransparent,
			DisableShadow:      true,
			WindowClass:        application.MacWindowClassPanel,
			PanelPreferences:   application.MacPanelPreferences{NonActivating: true, FloatingPanel: true},
			WindowLevel:        application.MacWindowLevelStatus,
			CollectionBehavior: panelBehavior,
		},
	})
	if p.opts.keyboard {
		p.window.OnWindowEvent(events.Mac.WindowDidResignKey, func(*application.WindowEvent) { p.opts.left() })
	}
	// Before the first show, which waits for this. As for the main window: the webview
	// paints its own empty-page colour until told not to, Wails' transparent backdrop or not.
	p.window.OnWindowEvent(events.Mac.WebViewDidFinishNavigation, func(*application.WindowEvent) {
		application.InvokeSync(func() {
			C.cfPanelConfigure(p.window.NativeWindow())
			clearWebViewBackground(p.window.NativeWindow())
			guardNavigation(p.window.NativeWindow(), p.opts.name, p.log)
		})
		p.mu.Lock()
		defer p.mu.Unlock()
		p.loaded = true
		if p.waiting {
			p.waiting = false
			p.orderIn()
		}
	})
}

// show orders the panel in, creating it first if need be. False when its page is still
// loading: it then shows once that is done, and an event sent now would not be heard.
func (p *panelWindow) show() bool {
	p.prepare()
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.loaded {
		p.waiting = true
		return false
	}
	p.orderIn()
	return true
}

// orderIn places the panel on the pointer's screen and orders it in without activating the
// app (Wails uses orderFrontRegardless for a non-activating panel).
func (p *panelWindow) orderIn() {
	application.InvokeSync(func() {
		var screens [panelMaxScreens]C.cfPanelScreen
		var px, py C.double
		n := int(C.cfPanelMetrics(&screens[0], panelMaxScreens, &px, &py))
		if n == 0 {
			return
		}
		list := make([]panelScreen, n)
		for i := range list {
			list[i] = panelScreen{Frame: goPanelRect(screens[i].frame), Visible: goPanelRect(screens[i].visible), SafeTop: float64(screens[i].safeTop)}
		}
		f := p.opts.place(panelScreenAt(list, float64(px), float64(py)))
		C.cfPanelPlace(p.window.NativeWindow(), C.double(f.X), C.double(f.Y), C.double(f.Width), C.double(f.Height))
	})
	p.window.Show()
	if p.opts.keyboard {
		panelLeft.Store(&p.opts.left)
		application.InvokeSync(func() { C.cfPanelTakeKeys(p.window.NativeWindow()) })
	}
}

func (p *panelWindow) hide() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.waiting = false
	if p.window == nil {
		return
	}
	if p.opts.keyboard {
		application.InvokeSync(func() { C.cfPanelGiveKeys(p.window.NativeWindow()) })
	}
	p.window.Hide()
}

// emit sends the page an event. Wails sends it to every window, so it carries nothing that is
// for this page alone.
func (p *panelWindow) emit(name string, data any) { p.window.EmitEvent(name, data) }

// exec runs js in the page and nowhere else. Before the page has loaded it waits.
func (p *panelWindow) exec(js string) {
	p.mu.Lock()
	window := p.window
	p.mu.Unlock()
	if window != nil {
		window.ExecJS(js)
	}
}

func goPanelRect(r C.cfPanelRect) panelRect {
	return panelRect{X: float64(r.x), Y: float64(r.y), Width: float64(r.width), Height: float64(r.height)}
}
