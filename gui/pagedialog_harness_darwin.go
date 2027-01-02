package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework WebKit -framework QuartzCore
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

// pageview_darwin.m's.
extern BOOL cfIgnoreOcclusion(WKWebView *view);

// The harness's window: never on screen, and the key window of an active app all the same, as a
// user's window in front is (drive_darwin.m's simulated focus does the same for a drive build). A
// page may open a dialog only in the key window (pageview_darwin.m, mayOpenDialog).
@interface CFHarnessWindow : NSWindow
@end
@implementation CFHarnessWindow
- (BOOL)isKeyWindow { return YES; }
- (BOOL)isMainWindow { return YES; }
- (BOOL)canBecomeKeyWindow { return YES; }
@end

// cfHarnessTurn turns the main run loop for seconds, handing AppKit's events on as the app does:
// the router's monitor (pageview_darwin.m, watchInput) sees them as it sees a user's.
static void cfHarnessTurn(double seconds) {
	NSDate *until = [NSDate dateWithTimeIntervalSinceNow:seconds];
	while (until.timeIntervalSinceNow > 0) {
		@autoreleasepool {
			NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]
			                                       inMode:NSDefaultRunLoopMode dequeue:YES];
			if (event) [NSApp sendEvent:event];
		}
	}
}

// AppKit hands a key to the window it holds as key itself, which a window never ordered in is not:
// name it there, as drive_darwin.m does for a drive build behind the user's windows.
static bool cfHarnessNameKey(NSWindow *win) {
	Ivar ivar = class_getInstanceVariable(NSApplication.class, "_keyWindow");
	if (!ivar || strcmp(ivar_getTypeEncoding(ivar), "@\"NSWindow\"")) return false;
	object_setIvar(NSApp, ivar, win);
	return true;
}

static WKWebView *cfHarnessShellOf(NSWindow *win) {
	for (NSView *child in win.contentView.subviews) {
		if ([child isKindOfClass:WKWebView.class] && ![child isKindOfClass:NSClassFromString(@"CFPageView")] &&
		    ![child isKindOfClass:NSClassFromString(@"CFDialogView")]) return (WKWebView *)child;
	}
	return nil;
}

// The view named: "shell", "page" (the one page), "dialog" (the top dialog's view), or nil.
static WKWebView *cfHarnessView(NSWindow *win, const char *which) {
	if (!strcmp(which, "shell")) return cfHarnessShellOf(win);
	WKWebView *found = nil;
	for (NSView *child in win.contentView.subviews) {
		if (!strcmp(which, "page") && [child isKindOfClass:NSClassFromString(@"CFPageView")]) found = (WKWebView *)child;
		if (!strcmp(which, "dialog") && [child isKindOfClass:NSClassFromString(@"CFDialogView")]) found = (WKWebView *)child;
	}
	return found;
}

static char *cfHarnessCopy(NSString *s) { return strdup((s ?: @"").UTF8String); }

// cfHarnessEval runs js (an expression) in the view's page world and gives back its value as
// JSON, or "error: …"; "" if no answer came in five seconds.
static char *cfHarnessEval(void *window, const char *which, const char *js) {
	@autoreleasepool {
		WKWebView *view = cfHarnessView((__bridge NSWindow *)window, which);
		if (!view) return cfHarnessCopy(@"error: no such view");
		__block NSString *out = nil;
		NSString *body = [NSString stringWithFormat:@"return JSON.stringify(await (async () => (%s))())", js];
		[view callAsyncJavaScript:body arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld
		        completionHandler:^(id value, NSError *error) {
			out = [(error ? [@"error: " stringByAppendingString:error.localizedDescription] : [NSString stringWithFormat:@"%@", value]) retain];
		}];
		NSDate *until = [NSDate dateWithTimeIntervalSinceNow:5];
		while (!out && until.timeIntervalSinceNow > 0) cfHarnessTurn(0.01);
		char *copy = cfHarnessCopy(out);
		[out release];
		return copy;
	}
}

static BOOL cfHarnessFirstMouse(id self, SEL sel, NSEvent *event) { return YES; }



// cfHarnessOpen makes the window and its shell, whose document posts to the router (post) and
// keeps what the router tells it (said). The router is installed by the caller (installPageRouter).
static void *cfHarnessOpen(void) {
	@autoreleasepool {
		[NSApplication sharedApplication];
		[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
		[NSApp finishLaunching];
		// AppKit knows that the window is not really in front, and gives a click only to a view that
		// takes the one that brings a window forward (drive_darwin.m's firstClick, for the same reason).
		Method first = class_getInstanceMethod(WKWebView.class, @selector(acceptsFirstMouse:));
		if (!class_addMethod(WKWebView.class, @selector(acceptsFirstMouse:), (IMP)cfHarnessFirstMouse, method_getTypeEncoding(first)))
			method_setImplementation(first, (IMP)cfHarnessFirstMouse);

		NSWindow *win = [[CFHarnessWindow alloc] initWithContentRect:NSMakeRect(0, 0, 900, 700) styleMask:NSWindowStyleMaskBorderless
		                                                    backing:NSBackingStoreBuffered defer:NO];
		win.releasedWhenClosed = NO;
		WKWebViewConfiguration *config = [[[WKWebViewConfiguration alloc] init] autorelease];
		config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
		WKWebView *shell = [[[WKWebView alloc] initWithFrame:win.contentView.bounds configuration:config] autorelease];
		shell.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
		[shell setValue:@NO forKey:@"drawsBackground"];
		cfIgnoreOcclusion(shell);
		[win.contentView addSubview:shell];
		[shell loadHTMLString:@"<!doctype html><html><body><input id=shellfield><script>"
			"window.said = []; window.shellKeys = []; window.shellPresses = [];"
			"addEventListener('pointerdown', (e) => { shellPresses.push([Math.round(e.clientX), Math.round(e.clientY)]) }, true);"
			"addEventListener('keydown', (e) => { shellKeys.push((e.metaKey ? 'cmd+' : '') + e.key) }, true);"
			"addEventListener('cf-page-view', (e) => { said.push(e.detail.packet) });"
			"window.post = (p) => { webkit.messageHandlers.pageViews.postMessage(p); return true };"
			"</script></body></html>" baseURL:nil];
		for (int i = 0; i < 500; i++) {
			cfHarnessTurn(0.01);
			char *ready = cfHarnessEval((__bridge void *)win, "shell", "typeof window.post");
			bool ok = !strcmp(ready, "\"function\"");
			free(ready);
			if (ok) break;
		}
		if (!cfHarnessNameKey(win)) return NULL;
		[win makeFirstResponder:shell];
		return (__bridge void *)win;
	}
}

// cfHarnessQuiet keeps the document of every view of the window drawing, though the window is not
// on screen: without it WebKit holds a hidden document's frames and timers.
static void cfHarnessQuiet(void *window) {
	for (NSView *child in ((__bridge NSWindow *)window).contentView.subviews) {
		if ([child isKindOfClass:WKWebView.class]) cfIgnoreOcclusion((WKWebView *)child);
	}
}

// cfHarnessKey presses and lets go of a key in the window, presses times, through NSApp as a
// user's key comes, and returns once AppKit and WebKit have had them.
static void cfHarnessKey(void *window, const char *chars, unsigned short code, unsigned long flags, int presses) {
	@autoreleasepool {
		NSWindow *win = (__bridge NSWindow *)window;
		NSString *s = [NSString stringWithUTF8String:chars];
		// All of them queued before AppKit hands on the first: presses as quick as can be.
		for (int i = 0; i < 2 * presses; i++) {
			NSEvent *event = [NSEvent keyEventWithType:i % 2 == 0 ? NSEventTypeKeyDown : NSEventTypeKeyUp location:NSZeroPoint
			                             modifierFlags:(NSEventModifierFlags)flags timestamp:NSProcessInfo.processInfo.systemUptime
			                              windowNumber:win.windowNumber context:nil characters:s charactersIgnoringModifiers:s
			                                 isARepeat:NO keyCode:code];
			[NSApp postEvent:event atStart:NO];
		}
		cfHarnessTurn(0.15);
		// What WebKit queued from the key has run once the documents answer.
		const char *views[] = {"shell", "page", "dialog"};
		for (int i = 0; i < 3; i++) {
			if (cfHarnessView(win, views[i])) free(cfHarnessEval(window, views[i], "0"));
		}
	}
}

// cfHarnessHold holds a key down for repeats of its repeat, then lets go, as a user's held key comes.
static void cfHarnessHold(void *window, const char *chars, unsigned short code, int repeats) {
	@autoreleasepool {
		NSWindow *win = (__bridge NSWindow *)window;
		NSString *s = [NSString stringWithUTF8String:chars];
		for (int i = 0; i < repeats + 2; i++) {
			BOOL up = i == repeats + 1;
			NSEvent *event = [NSEvent keyEventWithType:up ? NSEventTypeKeyUp : NSEventTypeKeyDown location:NSZeroPoint
			                             modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
			                              windowNumber:win.windowNumber context:nil characters:s charactersIgnoringModifiers:s
			                                 isARepeat:i > 0 && !up keyCode:code];
			[NSApp postEvent:event atStart:NO];
		}
		cfHarnessTurn(0.15);
		const char *views[] = {"shell", "page", "dialog"};
		for (int i = 0; i < 3; i++) {
			if (cfHarnessView(win, views[i])) free(cfHarnessEval(window, views[i], "0"));
		}
	}
}

// cfHarnessResponder says which view has the keyboard: shell, page, dialog, window (nobody) or other.
static char *cfHarnessResponder(void *window) {
	NSWindow *win = (__bridge NSWindow *)window;
	NSResponder *first = win.firstResponder;
	if (first == win || !first) return cfHarnessCopy(@"window");
	const char *views[] = {"shell", "page", "dialog"};
	for (int i = 0; i < 3; i++) {
		NSView *view = cfHarnessView(win, views[i]);
		if (view && [first isKindOfClass:NSView.class] && [(NSView *)first isDescendantOf:view]) return cfHarnessCopy([NSString stringWithUTF8String:views[i]]);
	}
	return cfHarnessCopy(@"other");
}

// cfHarnessHit says which of the window's views a press at (x, y) reaches, in the shell's CSS
// pixels from its top left: shell, page, dialog, or other.
static char *cfHarnessHit(void *window, double x, double y) {
	NSWindow *win = (__bridge NSWindow *)window;
	NSView *content = win.contentView;
	NSPoint at = NSMakePoint(x, content.isFlipped ? y : NSHeight(content.bounds) - y);
	NSView *hit = [content hitTest:at];
	const char *views[] = {"dialog", "page", "shell"};
	for (int i = 0; i < 3; i++) {
		NSView *view = cfHarnessView(win, views[i]);
		if (view && [hit isDescendantOf:view]) return cfHarnessCopy([NSString stringWithUTF8String:views[i]]);
	}
	return cfHarnessCopy(@"other");
}

static void cfHarnessTurnFor(double seconds) { cfHarnessTurn(seconds); }

// The window's point for (x, y) in the shell's CSS pixels from its top left.
static NSPoint cfHarnessPoint(NSWindow *win, double x, double y) {
	NSView *content = win.contentView;
	NSPoint at = NSMakePoint(x, content.isFlipped ? y : NSHeight(content.bounds) - y);
	return [content convertPoint:at toView:nil];
}

// cfHarnessMouse moves the pointer to (x, y), or presses and lets go there (press). AppKit routes no
// press in a window that is not on screen, so the harness does what NSWindow does with one, after
// NSApp has had it (its monitors): the view that the window's hitTest: finds there takes the
// keyboard and the press. A move goes to the owners of the top dialog's view's
// tracking areas, as AppKit hands it to them wherever the pointer is over the view.
static void cfHarnessMouse(void *window, double x, double y, bool press) {
	@autoreleasepool {
		NSWindow *win = (__bridge NSWindow *)window;
		NSPoint at = cfHarnessPoint(win, x, y);
		NSEventType types[] = {NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp};
		NSView *to = press ? [win.contentView hitTest:[win.contentView convertPoint:at fromView:nil]] : cfHarnessView(win, "dialog");
		int n = press ? 2 : 1;
		for (int i = 0; i < n; i++) {
			NSEvent *event = [NSEvent mouseEventWithType:press ? types[i] : NSEventTypeMouseMoved location:at modifierFlags:0
			                                   timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:win.windowNumber
			                                     context:nil eventNumber:0 clickCount:press ? 1 : 0 pressure:press && i == 0 ? 1 : 0];
			// NSApp first, where the router's monitor sees it (the window drops it, off screen).
			if (press) [NSApp sendEvent:event];
			if (!press) {
				for (NSTrackingArea *area in to.trackingAreas) {
					if ((area.options & NSTrackingMouseMoved) && [area.owner respondsToSelector:@selector(mouseMoved:)]) [area.owner mouseMoved:event];
				}
			}
			else if (i == 0) {
				// As NSWindow: the view pressed takes the keyboard, then has the press.
				if (to.acceptsFirstResponder) [win makeFirstResponder:to];
				[to mouseDown:event];
			}
			else [to mouseUp:event];
			cfHarnessTurn(0.05);
		}
		cfHarnessTurn(0.1);
		const char *views[] = {"shell", "page", "dialog"};
		for (int i = 0; i < 3; i++) {
			if (cfHarnessView(win, views[i])) free(cfHarnessEval(window, views[i], "0"));
		}
	}
}

// cfHarnessDraws says whether the top dialog's view draws at (x, y): in its bounds, and not cut out
// of its layer by a mask (CFDialogView's holes). -1 if there is no dialog.
static int cfHarnessDraws(void *window, double x, double y) {
	NSWindow *win = (__bridge NSWindow *)window;
	NSView *dialog = cfHarnessView(win, "dialog");
	if (!dialog) return -1;
	NSPoint local = [dialog convertPoint:cfHarnessPoint(win, x, y) fromView:nil];
	if (!NSPointInRect(local, dialog.bounds)) return 0;
	CALayer *mask = dialog.layer.mask;
	if (!mask) return 1;
	if (![mask isKindOfClass:CAShapeLayer.class]) return 0;
	CGPoint inMask = [mask convertPoint:[dialog convertPointToLayer:local] fromLayer:dialog.layer];
	CAShapeLayer *shape = (CAShapeLayer *)mask;
	return CGPathContainsPoint(shape.path, NULL, inMask, [shape.fillRule isEqual:kCAFillRuleEvenOdd]) ? 1 : 0;
}

// cfHarnessSnapshot draws what the view's document draws in the shell's CSS pixels (x, y, w, h), one
// pixel to a CSS pixel, into out (w*h RGBA, not premultiplied): its own pixels only, transparent where
// it draws nothing, neither another view's nor its mask. false if no picture came in five seconds.
static bool cfHarnessSnapshot(void *window, const char *which, double x, double y, int w, int h, unsigned char *out) {
	@autoreleasepool {
		NSWindow *win = (__bridge NSWindow *)window;
		WKWebView *view = cfHarnessView(win, which);
		if (!view) return false;
		NSRect inWindow = NSMakeRect(x, y, w, h);
		NSView *content = win.contentView;
		if (!content.isFlipped) inWindow.origin.y = NSHeight(content.bounds) - y - h;
		NSRect local = [view convertRect:inWindow fromView:content];
		WKSnapshotConfiguration *config = [[[WKSnapshotConfiguration alloc] init] autorelease];
		config.rect = local;
		config.snapshotWidth = @(w);
		config.afterScreenUpdates = YES;
		__block NSImage *picture = nil;
		__block bool done = false;
		[view takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
			picture = [image retain];
			done = true;
		}];
		NSDate *until = [NSDate dateWithTimeIntervalSinceNow:5];
		while (!done && until.timeIntervalSinceNow > 0) cfHarnessTurn(0.01);
		if (!picture) return false;
		CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
		CGContextRef ctx = CGBitmapContextCreate(out, w, h, 8, w * 4, space, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
		CGColorSpaceRelease(space);
		memset(out, 0, (size_t)w * h * 4);
		CGImageRef image = [picture CGImageForProposedRect:NULL context:nil hints:nil];
		if (ctx && image) CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), image);
		if (ctx) CGContextRelease(ctx);
		[picture release];
		// Back from premultiplied.
		for (int i = 0; i < w * h; i++) {
			unsigned char *p = out + i * 4;
			if (p[3] && p[3] < 255) {
				for (int c = 0; c < 3; c++) p[c] = (unsigned char)MIN(255, (p[c] * 255 + p[3] / 2) / p[3]);
			}
		}
		return image != NULL;
	}
}

// cfHarnessAlpha is the top dialog's view's alpha: 1 on screen, 0 out of sight; -1 with no dialog.
static double cfHarnessAlpha(void *window) {
	NSView *dialog = cfHarnessView((__bridge NSWindow *)window, "dialog");
	if (!dialog) return -1;
	return dialog.hidden ? 0 : dialog.alphaValue;
}

static void cfHarnessClose(void *window) {
	NSWindow *win = (__bridge NSWindow *)window;
	for (NSView *child in [[win.contentView.subviews copy] autorelease]) [child removeFromSuperview];
	[win close];
	[win release];
}
*/
import "C"

import (
	"fmt"
	"unsafe"
)

// dialogHarness is a window that is never on screen, with the app's real page views in it
// (pageview_darwin.m): a shell document that posts to the router as the app's does and keeps what
// the router tells it, and the plugin pages and dialogs it mounts. Keys go through NSApp as a
// user's do. Main thread only (runOnMainThread).
type dialogHarness struct{ win unsafe.Pointer }

func openDialogHarness() (*dialogHarness, bool) {
	win := C.cfHarnessOpen()
	if win == nil || !installPageRouter(win, false) {
		return nil, false
	}
	return &dialogHarness{win: win}, true
}

// eval runs a JavaScript expression in "shell", "page" or "dialog" and returns its value as JSON.
func (h *dialogHarness) eval(view, js string) string {
	v := C.CString(view)
	defer C.free(unsafe.Pointer(v))
	s := C.CString(js)
	defer C.free(unsafe.Pointer(s))
	out := C.cfHarnessEval(h.win, v, s)
	defer C.free(unsafe.Pointer(out))
	return C.GoString(out)
}

// quiet keeps every view's document drawing, though the window is not on screen.
func (h *dialogHarness) quiet() { C.cfHarnessQuiet(h.win) }

func (h *dialogHarness) key(chars string, code uint16, flags uint64) { h.keys(chars, code, flags, 1) }

// hold holds a key down while it repeats, then lets go.
func (h *dialogHarness) hold(chars string, code uint16, repeats int) {
	s := C.CString(chars)
	defer C.free(unsafe.Pointer(s))
	C.cfHarnessHold(h.win, s, C.ushort(code), C.int(repeats))
}

// keys presses a key n times, each press queued before AppKit hands on the first.
func (h *dialogHarness) keys(chars string, code uint16, flags uint64, n int) {
	s := C.CString(chars)
	defer C.free(unsafe.Pointer(s))
	C.cfHarnessKey(h.win, s, C.ushort(code), C.ulong(flags), C.int(n))
}

func (h *dialogHarness) responder() string {
	out := C.cfHarnessResponder(h.win)
	defer C.free(unsafe.Pointer(out))
	return C.GoString(out)
}

func (h *dialogHarness) hit(x, y float64) string {
	out := C.cfHarnessHit(h.win, C.double(x), C.double(y))
	defer C.free(unsafe.Pointer(out))
	return C.GoString(out)
}

func (h *dialogHarness) turn(seconds float64) { C.cfHarnessTurnFor(C.double(seconds)) }

// move puts the pointer at (x, y) in the shell's CSS pixels; press presses and lets go there.
func (h *dialogHarness) move(x, y float64)  { C.cfHarnessMouse(h.win, C.double(x), C.double(y), false) }
func (h *dialogHarness) press(x, y float64) { C.cfHarnessMouse(h.win, C.double(x), C.double(y), true) }

// draws: 1 the top dialog's view draws at (x, y), 0 it does not, -1 there is none.
func (h *dialogHarness) draws(x, y float64) int {
	return int(C.cfHarnessDraws(h.win, C.double(x), C.double(y)))
}

// rgba is a pixel, not premultiplied.
type rgba struct{ r, g, b, a uint8 }

// snapshot is what a view's document draws in the shell's CSS pixels (x, y, w, h), row by row: its
// own pixels only.
func (h *dialogHarness) snapshot(view string, x, y float64, w, hgt int) ([]rgba, bool) {
	v := C.CString(view)
	defer C.free(unsafe.Pointer(v))
	buf := make([]byte, w*hgt*4)
	if !C.cfHarnessSnapshot(h.win, v, C.double(x), C.double(y), C.int(w), C.int(hgt), (*C.uchar)(unsafe.Pointer(&buf[0]))) {
		return nil, false
	}
	out := make([]rgba, w*hgt)
	for i := range out {
		out[i] = rgba{buf[i*4], buf[i*4+1], buf[i*4+2], buf[i*4+3]}
	}
	return out, true
}

// alpha is the top dialog's view's alpha: 1 on screen, 0 out of sight, -1 with no dialog.
func (h *dialogHarness) alpha() float64 { return float64(C.cfHarnessAlpha(h.win)) }

// composite is what the window shows in the shell's CSS pixels (x, y, w, h): the top dialog's view,
// through its mask and at its alpha, over the shell's. The two documents draw in processes of their
// own, and WindowServer lays one over the other as this does.
func (h *dialogHarness) composite(x, y float64, w, hgt int) ([]rgba, error) {
	shell, ok := h.snapshot("shell", x, y, w, hgt)
	if !ok {
		return nil, fmt.Errorf("no picture of the shell")
	}
	dialog, ok := h.snapshot("dialog", x, y, w, hgt)
	if !ok {
		return nil, fmt.Errorf("no picture of the dialog")
	}
	alpha := h.alpha()
	out := make([]rgba, len(shell))
	for i := range shell {
		px, py := x+float64(i%w)+0.5, y+float64(i/w)+0.5
		under, over := shell[i], dialog[i]
		a := float64(over.a) / 255 * alpha
		if h.draws(px, py) != 1 {
			a = 0
		}
		mix := func(o, u uint8) uint8 { return uint8(float64(o)*a + float64(u)*(1-a) + 0.5) }
		out[i] = rgba{mix(over.r, under.r), mix(over.g, under.g), mix(over.b, under.b), 255}
	}
	return out, nil
}

func (h *dialogHarness) close() { C.cfHarnessClose(h.win) }

// The key codes that the tests press (the modifier flags are althold.go's).
const (
	keyTab    = 48
	keyEscape = 53
	keyK      = 40
)
