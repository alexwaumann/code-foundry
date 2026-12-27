package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Foundation -framework CoreServices
#import <Foundation/Foundation.h>
#import <CoreServices/CoreServices.h>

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
*/
import "C"

// quitReason is the reason of the quit Apple event being handled, or 0 for a quit without one.
// Only applicationShouldTerminate: (ShouldQuit), on the main thread, sees that event.
func quitReason() uint32 { return uint32(C.cfQuitReason()) }
