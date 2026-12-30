package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>
#include <stdbool.h>

// pageview_darwin.m's.
extern BOOL cfMayTakeKeyboard(NSView *view, BOOL blocked, NSView *(*back)(NSWindow *));

@interface CFKeyboardCaseView : NSView
@property BOOL blocked;
@end

static NSView *cfKeyboardCaseShell;
static NSView *cfKeyboardCaseShellOf(NSWindow *win) { return cfKeyboardCaseShell; }

@implementation CFKeyboardCaseView
- (BOOL)acceptsFirstResponder { return YES; }
// As CFPageView's.
- (BOOL)becomeFirstResponder {
    return !self.blocked || (cfMayTakeKeyboard(self, YES, cfKeyboardCaseShellOf) && [super becomeFirstResponder]);
}
@end

// cfPageKeyboardCase: a window with a shell and a page, the shell with the keyboard. The page asks
// for it, as WebKit does at a focus() in its document. Who has it once the main queue has run: 0
// the shell, 1 the page, 2 the window itself (nobody). On the main thread (runOnMainThread).
static int cfPageKeyboardCase(bool blocked) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSWindow *win = [[[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 200, 100) styleMask:NSWindowStyleMaskBorderless
                                                       backing:NSBackingStoreBuffered defer:YES] autorelease];
        win.releasedWhenClosed = NO;
        CFKeyboardCaseView *shell = [[[CFKeyboardCaseView alloc] initWithFrame:NSMakeRect(0, 0, 100, 100)] autorelease];
        CFKeyboardCaseView *page = [[[CFKeyboardCaseView alloc] initWithFrame:NSMakeRect(100, 0, 100, 100)] autorelease];
        page.blocked = blocked;
        [win.contentView addSubview:shell];
        [win.contentView addSubview:page];
        cfKeyboardCaseShell = shell;
        [win makeFirstResponder:shell];
        [win makeFirstResponder:page];
        for (int i = 0; i < 10; i++) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.01, false);
        NSResponder *first = win.firstResponder;
        cfKeyboardCaseShell = nil;
        return first == shell ? 0 : first == page ? 1 : 2;
    }
}
*/
import "C"

// pageKeyboardCase says who has the keyboard after a page asked for it (cfPageKeyboardCase): 0 the
// shell, 1 the page, 2 nobody.
func pageKeyboardCase(blocked bool) int { return int(C.cfPageKeyboardCase(C.bool(blocked))) }
