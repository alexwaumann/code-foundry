package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework CoreServices
#import <Cocoa/Cocoa.h>
#import <CoreServices/CoreServices.h>
#import <objc/runtime.h>
#include <string.h>

// cfHoldsQuit is Go's (terminate_export_darwin.go): quitGate.holds.
extern int cfHoldsQuit(unsigned int reason);

// The reason a quit Apple event that is being handled carries (kAEQuitReason), else 0. macOS
// sends one with a reason for a log out, a restart, a shutdown and a quit of every app; ⌘Q, the
// menu bar's and the Dock's Quit carry none.
static unsigned int cfQuitReason(void) {
	NSAppleEventDescriptor *ev = [[NSAppleEventManager sharedAppleEventManager] currentAppleEvent];
	if (ev == nil || [ev eventClass] != kCoreEventClass || [ev eventID] != kAEQuitApplication) return 0;
	NSAppleEventDescriptor *why = [ev attributeDescriptorForKeyword:kAEQuitReason];
	if (why == nil) why = [ev paramDescriptorForKeyword:kAEQuitReason];
	if (why == nil) return 0;
	OSType code = [why typeCodeValue];
	return code != 0 ? code : [why enumCodeValue];
}

typedef NSApplicationTerminateReply (*cfTerminateIMP)(id, SEL, NSApplication *);

// Wails's applicationShouldTerminate:, which cfShouldTerminate replaces and calls.
static cfTerminateIMP cfWailsTerminate;
// The delegate of a quit that is held, until its reply.
static id cfHeldDelegate;

// applicationShouldTerminate: on Wails's AppDelegate. Wails answers NSTerminateNow or
// NSTerminateCancel (gui/quit.go's shouldQuit); a log out that it cancelled would be called
// off. A quit that holds is NSTerminateLater instead, and cfReplyTerminate answers it.
static NSApplicationTerminateReply cfShouldTerminate(id self, SEL _cmd, NSApplication *sender) {
	if (cfHeldDelegate == nil && cfHoldsQuit(cfQuitReason())) {
		cfHeldDelegate = self;
		return NSTerminateLater;
	}
	return cfWailsTerminate(self, _cmd, sender);
}

// cfInstallTerminate puts cfShouldTerminate in place of Wails's method. Returns NULL, or why it
// could not; Wails's method then stays, and a log out goes as before.
static const char *cfInstallTerminate(void) {
	Class cls = objc_getClass("AppDelegate");
	if (cls == Nil) return "Wails has no AppDelegate class";
	Method m = class_getInstanceMethod(cls, @selector(applicationShouldTerminate:));
	if (m == NULL) return "Wails's AppDelegate has no applicationShouldTerminate:";
	if (method_getImplementation(m) == (IMP)cfShouldTerminate) return NULL;
	const char *types = method_getTypeEncoding(m);
	// NSApplicationTerminateReply (an NSUInteger) from self, _cmd and an NSApplication.
	if (types == NULL || strcmp(types, "Q24@0:8@16") != 0) return "Wails's applicationShouldTerminate: has another signature";
	cfWailsTerminate = (cfTerminateIMP)method_setImplementation(m, (IMP)cfShouldTerminate);
	return NULL;
}

// cfTerminateInstalled is whether cfShouldTerminate is in place.
static int cfTerminateInstalled(void) {
	Class cls = objc_getClass("AppDelegate");
	Method m = cls == Nil ? NULL : class_getInstanceMethod(cls, @selector(applicationShouldTerminate:));
	return m != NULL && method_getImplementation(m) == (IMP)cfShouldTerminate;
}

// cfReplyTerminate answers the held quit, on the main thread. A yes first runs Wails's method,
// which the gate now lets through, for what Wails does before the app ends (its shutdown
// hooks, the windows closing), as it would have had the quit gone at once.
static void cfReplyTerminate(int quit) {
	id delegate = cfHeldDelegate;
	if (delegate == nil) return;
	cfHeldDelegate = nil;
	if (quit) quit = cfWailsTerminate(delegate, @selector(applicationShouldTerminate:), NSApp) == NSTerminateNow;
	[NSApp replyToApplicationShouldTerminate:quit ? YES : NO];
}
*/
import "C"

import (
	"errors"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// quitReason is the reason of the quit Apple event being handled, or 0 for a quit without one.
// Only applicationShouldTerminate: (ShouldQuit), on the main thread, sees that event.
func quitReason() uint32 { return uint32(C.cfQuitReason()) }

// terminateGate is the gate the held quit asks (cfHoldsQuit).
var terminateGate atomic.Pointer[quitGate]

// installTerminate lets `q` hold a quit that macOS sends for a log out, a restart or a shutdown
// (quit.go). Call it before the app runs. An error leaves the quit as Wails has it: it goes at
// once, and the daemon's unsaved text with the session.
func installTerminate(q *quitGate) error {
	if why := C.cfInstallTerminate(); why != nil {
		return errors.New(C.GoString(why))
	}
	q.reply = replyTerminate
	terminateGate.Store(q)
	return nil
}

// replyTerminate answers the held quit. AppKit holds it in NSModalPanelRunLoopMode, where a
// timer of the default mode never fires, and when the quit came inside a block of the main
// dispatch queue, that queue waits for the reply too: Wails's Invoke runs in the common modes
// (CFRunLoopPerformBlock), and so reaches the main thread in both. When the main thread is
// stuck no reply lands, and macOS gives up on the app by itself.
func replyTerminate(quit bool) {
	q := C.int(0)
	if quit {
		q = 1
	}
	application.InvokeAsync(func() { C.cfReplyTerminate(q) })
}

// terminateInstalled is whether installTerminate has put its method in place.
func terminateInstalled() bool { return C.cfTerminateInstalled() != 0 }
