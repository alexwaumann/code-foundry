package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>
#include <stdbool.h>

// pageview_darwin.m's.
extern Class cfImageAnalysisOverlay(void);
extern NSView *cfPageHit(NSView *page, NSView *hit, BOOL fullscreen, Class overlay);

// cfPageHitCase lays out a page view with VisionKit's overlay in it, a view in the overlay and one
// beside it, and an overlay that holds the page, and asks the page who takes a hit on one of them
// (where: 0 in the overlay, 1 the overlay itself, 2 beside it, 3 in the overlay above the page).
// 1: the page; 0: the hit itself. The overlay's class is VisionKit's when the process has it, or
// one made here with its name.
static int cfPageHitCase(int where, bool fullscreen, bool missing) {
	@autoreleasepool {
		Class overlay = cfImageAnalysisOverlay();
		if (!overlay) {
			overlay = objc_allocateClassPair(NSView.class, "VKCImageAnalysisOverlayView", 0);
			objc_registerClassPair(overlay);
		}
		NSRect box = NSMakeRect(0, 0, 100, 100);
		NSView *above = [[[overlay alloc] initWithFrame:box] autorelease];
		NSView *page = [[[NSView alloc] initWithFrame:box] autorelease];
		NSView *own = [[[overlay alloc] initWithFrame:box] autorelease];
		NSView *highlight = [[[NSView alloc] initWithFrame:box] autorelease];
		NSView *beside = [[[NSView alloc] initWithFrame:box] autorelease];
		NSView *content = [[[NSView alloc] initWithFrame:box] autorelease];
		[above addSubview:content];
		[content addSubview:page];
		[page addSubview:beside];
		[page addSubview:own];
		[own addSubview:highlight];
		NSView *hit = @[highlight, own, beside, page][where];
		return cfPageHit(page, hit, fullscreen, missing ? Nil : cfImageAnalysisOverlay()) == page && hit != page;
	}
}
*/
import "C"

// pageTakesHit says whether a page view takes a hit in its tree for itself (cfPageHitCase).
func pageTakesHit(where int, fullscreen, missing bool) bool {
	return C.cfPageHitCase(C.int(where), C.bool(fullscreen), C.bool(missing)) == 1
}
