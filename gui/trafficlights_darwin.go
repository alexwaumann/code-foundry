package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>

// The traffic lights are native, so the page zoom (the webview's, AppService.SetZoom) cannot move
// them. Like T3 Code (Electron's setWindowButtonPosition) we move them with the zoomed
// title band instead: centerY is the top bar's centre in points below the window's
// top edge (buttonCenterY below). AppKit lays the title bar out again whenever it likes (a
// resize, leaving full screen, key and main changes, and times no window notification names:
// a user's lights sat at AppKit's y=26 after launch until the zoom changed), so each button
// posts its frame changes and is put back when AppKit moves it. The window notifications
// stay: they find buttons AppKit made anew. At 100% the target is AppKit's own (y=26).
// Observers are installed once per window and once per button; the target lives in an
// associated object on the window.

static char kCFButtonCenterYKey;
static char kCFButtonWatchedKey;
// Set while cfApplyWindowButtons moves a button: its own frame change is not AppKit's.
static BOOL cfApplyingWindowButtons = NO;
// A re-apply is queued for the end of the current pass on the main queue.
static BOOL cfApplyPending = NO;

static void cfApplyWindowButtons(NSWindow* w);

// cfWatchWindowButton has b (a button, or the title bar view the buttons are placed in) post
// its frame changes and re-applies the position on each.
static void cfWatchWindowButton(NSView* b) {
	if (objc_getAssociatedObject(b, &kCFButtonWatchedKey) != nil) return;
	objc_setAssociatedObject(b, &kCFButtonWatchedKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	b.postsFrameChangedNotifications = YES;
	[[NSNotificationCenter defaultCenter] addObserverForName:NSViewFrameDidChangeNotification object:b queue:nil usingBlock:^(NSNotification* note) {
		NSWindow* win = ((NSView*)note.object).window;
		if (win == nil || cfApplyingWindowButtons) return;
		cfApplyWindowButtons(win);
		// And once AppKit's layout pass is over: it may place a button after this one
		// without posting (seen: the zoom button stayed at AppKit's y after a resize).
		if (cfApplyPending) return;
		cfApplyPending = YES;
		dispatch_async(dispatch_get_main_queue(), ^{
			cfApplyPending = NO;
			cfApplyWindowButtons(win);
		});
	}];
}

static void cfApplyWindowButtons(NSWindow* w) {
	NSNumber* target = objc_getAssociatedObject(w, &kCFButtonCenterYKey);
	if (target == nil || ([w styleMask] & NSWindowStyleMaskFullScreen)) return;
	double centerY = target.doubleValue;
	NSButton* buttons[3] = {
		[w standardWindowButton:NSWindowCloseButton],
		[w standardWindowButton:NSWindowMiniaturizeButton],
		[w standardWindowButton:NSWindowZoomButton],
	};
	for (int i = 0; i < 3; i++) {
		NSButton* b = buttons[i];
		NSView* bar = b.superview;
		if (b == nil || bar == nil) continue;
		cfWatchWindowButton(b);
		cfWatchWindowButton(bar);
		NSRect f = b.frame;
		// The title bar view is bottom-left origin unless flipped.
		double y = bar.isFlipped ? centerY - f.size.height / 2 : bar.frame.size.height - centerY - f.size.height / 2;
		if (f.origin.y == y) continue;
		f.origin.y = y;
		cfApplyingWindowButtons = YES;
		b.frame = f;
		cfApplyingWindowButtons = NO;
	}
}

static void cfSetWindowButtonCenterY(void* nsWindow, double centerY) {
	NSWindow* w = (__bridge NSWindow*)nsWindow;
	dispatch_async(dispatch_get_main_queue(), ^{
		BOOL installed = objc_getAssociatedObject(w, &kCFButtonCenterYKey) != nil;
		objc_setAssociatedObject(w, &kCFButtonCenterYKey, @(centerY), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
		if (!installed) {
			NSNotificationCenter* nc = [NSNotificationCenter defaultCenter];
			NSArray* names = @[NSWindowDidResizeNotification, NSWindowDidEndLiveResizeNotification, NSWindowDidExitFullScreenNotification, NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification, NSWindowDidBecomeMainNotification, NSWindowDidResignMainNotification];
			for (NSString* name in names) {
				[nc addObserverForName:name object:w queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification* note) {
					cfApplyWindowButtons((NSWindow*)note.object);
				}];
			}
		}
		cfApplyWindowButtons(w);
	});
}
*/
import "C"

import "unsafe"

// The title band's height in CSS px at 100% zoom (points on screen), copied from
// frontend/src/components/window/titleBand.ts (TITLE_BAND_HEIGHT): the top bar's 28px
// controls with the 12px shell gap above and below. Its row centres on its middle
// (TITLE_BAND_CENTER, 26), which is also where the hidden-inset title bar puts the lights.
const titleBandHeight = 52

// buttonCenterY is where the traffic lights centre, in points below the window's top
// edge, at a page zoom (percent): the title band's middle, zoomed.
func buttonCenterY(zoomPercent int) float64 {
	return titleBandHeight / 2.0 * float64(zoomPercent) / 100
}

// positionWindowButtons centres the traffic lights on the top bar's row at the given page
// zoom (percent). Safe from any goroutine; the work runs on the main thread.
func positionWindowButtons(nsWindow unsafe.Pointer, zoomPercent int) {
	if nsWindow == nil || zoomPercent <= 0 {
		return
	}
	C.cfSetWindowButtonCenterY(nsWindow, C.double(buttonCenterY(zoomPercent)))
}
