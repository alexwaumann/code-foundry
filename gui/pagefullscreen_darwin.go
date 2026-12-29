package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework WebKit
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

// pageview_darwin.m's.
extern NSDictionary *cfFullscreenPacket(WKFullscreenState state);
extern void cfExitFullscreen(WKWebView *page, NSString *script, void (^done)(void));

// cfFullscreenPacketJSON is the packet for state as JSON (malloc'd), whose booleans and numbers
// stay apart as they do when WebKit hands the packet to the shell's script.
static char *cfFullscreenPacketJSON(long state) {
	@autoreleasepool {
		NSData *json = [NSJSONSerialization dataWithJSONObject:cfFullscreenPacket((WKFullscreenState)state)
		                                               options:NSJSONWritingSortedKeys error:nil];
		return strdup(json ? [[[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] autorelease].UTF8String : "");
	}
}

// cfTurn turns the main run loop until done says yes, for ten seconds at most.
static bool cfTurn(BOOL (^done)(void)) {
	NSDate *until = [NSDate dateWithTimeIntervalSinceNow:10];
	while (!done()) {
		if (until.timeIntervalSinceNow < 0) return false;
		[NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
	}
	return true;
}

// cfPageExitCalls loads a page that has a fullscreenElement and an exitFullscreen of its own in its
// world, runs script as the window does (cfExitFullscreen), or in the page's world, and says how
// many times the page's exitFullscreen ran; -1 if WebKit did not answer. On the main thread.
static int cfPageExitCalls(const char *script, bool inPageWorld) {
	@autoreleasepool {
		WKWebViewConfiguration *config = [[[WKWebViewConfiguration alloc] init] autorelease];
		config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
		NSString *own = @"Object.defineProperty(Document.prototype, 'fullscreenElement', { get() { return document.documentElement } });"
			"document.exitFullscreen = Document.prototype.exitFullscreen = function () { window.exits = (window.exits || 0) + 1; return Promise.resolve() };";
		[config.userContentController addUserScript:[[[WKUserScript alloc] initWithSource:own
			injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES] autorelease]];
		WKWebView *view = [[[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 100, 100) configuration:config] autorelease];
		[view loadHTMLString:@"<p>page</p>" baseURL:nil];
		__block BOOL loaded = NO;
		if (!cfTurn(^BOOL {
			[view evaluateJavaScript:@"document.body ? document.body.textContent : ''" completionHandler:^(id text, NSError *error) {
				if ([text isEqual:@"page"]) loaded = YES;
			}];
			NSDate *pause = [NSDate dateWithTimeIntervalSinceNow:0.05];
			while (!loaded && pause.timeIntervalSinceNow > 0) [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:pause];
			return loaded;
		})) return -1;
		__block BOOL ran = NO;
		NSString *body = [NSString stringWithUTF8String:script];
		if (inPageWorld) {
			[view callAsyncJavaScript:body arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld
			        completionHandler:^(id result, NSError *error) { ran = YES; }];
		} else {
			cfExitFullscreen(view, body, ^{ ran = YES; });
		}
		if (!cfTurn(^BOOL { return ran; })) return -1;
		__block int exits = -1;
		[view evaluateJavaScript:@"window.exits || 0" completionHandler:^(id n, NSError *error) {
			exits = [n isKindOfClass:NSNumber.class] ? [n intValue] : -1;
		}];
		if (!cfTurn(^BOOL { return exits >= 0; })) return -1;
		return exits;
	}
}
*/
import "C"

import "unsafe"

// fullscreenPacket is what the shell hears of a page's full screen in WebKit's state (WKFullscreenState).
func fullscreenPacket(state int) string {
	out := C.cfFullscreenPacketJSON(C.long(state))
	defer C.free(unsafe.Pointer(out))
	return C.GoString(out)
}

// pageExitCalls is how many times a page's own exitFullscreen ran when the window took it out of
// full screen with script, or when script ran in the page's world instead (inPageWorld). It
// needs the main thread (runOnMainThread).
func pageExitCalls(script string, inPageWorld bool) int {
	s := C.CString(script)
	defer C.free(unsafe.Pointer(s))
	return int(C.cfPageExitCalls(s, C.bool(inPageWorld)))
}
