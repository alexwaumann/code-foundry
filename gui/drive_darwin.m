//go:build mcp

// What scripts/gui-drive.sh does in the app's own window (drive_darwin.go): real input, through
// NSApp's queue, script in a page's own web view, and the window's pixels. All of it is the app
// acting on itself, so macOS asks for neither Accessibility nor Screen Recording.
#import <Cocoa/Cocoa.h>
#import <CoreImage/CoreImage.h>
#import <CoreMedia/CoreMedia.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>
#import <objc/runtime.h>
#include <dlfcn.h>

extern WKWebView *cfShotWebView(NSView *view);
// cfDriveDone is Go's (drive_export_darwin.go): the result of request token, or why there is none.
extern void cfDriveDone(uintptr_t token, const char *result, const char *err);

static void done(uintptr_t token, id result, NSString *err) {
    NSData *json = result ? [NSJSONSerialization dataWithJSONObject:result options:NSJSONWritingFragmentsAllowed error:nil] : nil;
    NSString *text = json ? [[[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] autorelease] : @"null";
    cfDriveDone(token, text.UTF8String, err.UTF8String);
}

// The pages are the shell's siblings (pageview_darwin.m, which keeps its classes to itself).
static NSArray<WKWebView *> *pagesOf(NSWindow *win) {
    NSMutableArray *pages = [NSMutableArray array];
    for (NSView *view in win.contentView.subviews) {
        if ([view isKindOfClass:NSClassFromString(@"CFPageView")]) [pages addObject:view];
    }
    return pages;
}

// The windows of pages' dialogs, siblings of the shell above it over the whole app (pageview_darwin.m).
static NSArray<WKWebView *> *dialogsOf(NSWindow *win) {
    NSMutableArray *dialogs = [NSMutableArray array];
    for (NSView *view in win.contentView.subviews) {
        if ([view isKindOfClass:NSClassFromString(@"CFDialogView")]) [dialogs addObject:view];
    }
    return dialogs;
}

// A dialog's name for the drive: its page's, and its key in that page.
static NSString *dialogID(WKWebView *dialog) {
    return [NSString stringWithFormat:@"%@/%@", [[dialog valueForKey:@"owner"] valueForKey:@"pageID"], [dialog valueForKey:@"key"]];
}

static WKWebView *viewNamed(NSWindow *win, NSString *identifier) {
    if (!identifier.length) return cfShotWebView(win.contentView);
    for (WKWebView *page in pagesOf(win)) {
        if ([[page valueForKey:@"pageID"] isEqual:identifier]) return page;
    }
    for (WKWebView *dialog in dialogsOf(win)) {
        if ([dialogID(dialog) isEqual:identifier]) return dialog;
    }
    return nil;
}

// Simulated focus: the driven window says that it is the key window of an active app, and WebKit
// draws its views though nobody can see them. A drive build starts with it (addDrive).
static BOOL simulated;
static NSWindow *driven;
static BOOL (*windowIsKey)(id, SEL), (*windowIsMain)(id, SEL), (*appIsActive)(id, SEL);
static NSWindow *(*appKeyWindow)(id, SEL), *(*appMainWindow)(id, SEL);
static void (*pageMoved)(id, SEL), (*dialogMoved)(id, SEL);
static BOOL (*takesFirstClick)(id, SEL, NSEvent *);

static BOOL isKey(id self, SEL sel) {
    // Its sheet has the keyboard while it is open, as for a user.
    return simulated && self == driven ? driven.attachedSheet == nil : windowIsKey(self, sel);
}
static BOOL isMain(id self, SEL sel) { return (simulated && self == driven) || windowIsMain(self, sel); }
static BOOL isActive(id self, SEL sel) { return simulated || appIsActive(self, sel); }

// Where a menu's key equivalent goes, such as Select All.
static NSWindow *theKeyWindow(id self, SEL sel) { return simulated ? driven.attachedSheet ?: driven : appKeyWindow(self, sel); }
static NSWindow *theMainWindow(id self, SEL sel) { return simulated ? driven : appMainWindow(self, sel); }

// AppKit knows better than isKeyWindow whether the window is really in front, and then gives a
// click only to a view that takes the one which brings a window forward.
static BOOL firstClick(id self, SEL sel, NSEvent *event) {
    return (simulated && [self window] == driven) || takesFirstClick(self, sel, event);
}

static void watchOcclusion(WKWebView *view, BOOL on) {
    SEL sel = NSSelectorFromString(@"_setWindowOcclusionDetectionEnabled:");
    if ([view respondsToSelector:sel]) ((void (*)(id, SEL, BOOL))objc_msgSend)(view, sel, on);
}

static void didMove(id self, SEL sel) {
    // Before WebKit takes the move as its reason to look whether the page can be seen.
    if (simulated) watchOcclusion(self, NO);
    pageMoved(self, sel);
}

// A page's dialog is a view of its own over the window (CFDialogView): the same, or its document is
// hidden and gets no frames, and never says that it is drawn.
static void dialogDidMove(id self, SEL sel) {
    if (simulated) watchOcclusion(self, NO);
    dialogMoved(self, sel);
}

static IMP override(Class cls, SEL sel, IMP with) {
    Method method = class_getInstanceMethod(cls, sel);
    IMP was = method_getImplementation(method);
    if (!class_addMethod(cls, sel, with, method_getTypeEncoding(method))) method_setImplementation(method, with);
    return was;
}

// A drive build opens behind the user's windows and takes nothing from the app in front. As it
// launches, Wails activates the app and shows its window with makeKeyAndOrderFront, which would
// put it over what the user is doing; while it is driven with simulated focus, neither happens.
// Real focus, asked for by name (cfDriveFocus), lets it come forward again, as whenKey brings it.
static BOOL behind = YES;
static void (*appActivate)(id, SEL, BOOL);
static void (*windowFront)(id, SEL, id);

static void activateUnlessBehind(id self, SEL sel, BOOL ignoringOthers) {
    if (!behind) appActivate(self, sel, ignoringOthers);
}

static void frontUnlessBehind(id self, SEL sel, id sender) {
    // Unless the user brought the app forward, by its Dock icon say (NSApp.active is simulated).
    if (behind && !NSRunningApplication.currentApplication.active) [self orderBack:sender];
    else windowFront(self, sel, sender);
}

// Before the app runs, so that its first activation and its window's first show stay behind.
void cfDriveStartBehind(void) {
    appActivate = (void (*)(id, SEL, BOOL))override(NSApplication.class, @selector(activateIgnoringOtherApps:), (IMP)activateUnlessBehind);
    windowFront = (void (*)(id, SEL, id))override(NSWindow.class, @selector(makeKeyAndOrderFront:), (IMP)frontUnlessBehind);
}

// AppKit gives a key to the window it keeps as key itself, not to the one keyWindow names. A drive
// window that opened behind (cfDriveStartBehind) was never key, so under simulated focus no key
// would arrive anywhere: the drive names it there before it posts keys. Measured in an AppKit
// program; in an app that is not active, no public call sets it (makeKeyWindow does not).
static Ivar keyWindowIvar(void) {
    Ivar ivar = class_getInstanceVariable(NSApplication.class, "_keyWindow");
    return ivar && !strcmp(ivar_getTypeEncoding(ivar), "@\"NSWindow\"") ? ivar : NULL;
}
static BOOL named;

// The window itself, as it was once a launch in front had made it key: never a sheet, which goes
// while AppKit would still hold it there.
static BOOL nameKeyWindow(NSWindow *win) {
    Ivar ivar = keyWindowIvar();
    if (!ivar) return NO;
    if (object_getIvar(NSApp, ivar) != win) {
        object_setIvar(NSApp, ivar, win);
        named = YES;
    }
    return YES;
}

// What the drive named goes when real focus is asked for, unless the app has come forward since,
// and then AppKit's own key window is in place of it.
static void unnameKeyWindow(void) {
    Ivar ivar = keyWindowIvar();
    if (named && ivar && !NSRunningApplication.currentApplication.active) object_setIvar(NSApp, ivar, nil);
    named = NO;
}

void cfDriveFocus(void *window, bool simulate, uintptr_t token) {
    static dispatch_once_t once;
    driven = (__bridge NSWindow *)window;
    dispatch_once(&once, ^{
        windowIsKey = (BOOL (*)(id, SEL))override(driven.class, @selector(isKeyWindow), (IMP)isKey);
        windowIsMain = (BOOL (*)(id, SEL))override(driven.class, @selector(isMainWindow), (IMP)isMain);
        appIsActive = (BOOL (*)(id, SEL))override(NSApp.class, @selector(isActive), (IMP)isActive);
        appKeyWindow = (NSWindow *(*)(id, SEL))override(NSApp.class, @selector(keyWindow), (IMP)theKeyWindow);
        appMainWindow = (NSWindow *(*)(id, SEL))override(NSApp.class, @selector(mainWindow), (IMP)theMainWindow);
        takesFirstClick = (BOOL (*)(id, SEL, NSEvent *))override(WKWebView.class, @selector(acceptsFirstMouse:), (IMP)firstClick);
        pageMoved = (void (*)(id, SEL))override(NSClassFromString(@"CFPageView"), @selector(viewDidMoveToWindow), (IMP)didMove);
        dialogMoved = (void (*)(id, SEL))override(NSClassFromString(@"CFDialogView"), @selector(viewDidMoveToWindow), (IMP)dialogDidMove);
    });
    simulated = simulate;
    behind = simulate;
    if (!simulate) unnameKeyWindow();
    for (WKWebView *view in [pagesOf(driven) arrayByAddingObject:cfShotWebView(driven.contentView)]) watchOcclusion(view, !simulate);
    for (WKWebView *view in dialogsOf(driven)) watchOcclusion(view, !simulate);
    // WebKit asks again when the window says so, and only then: until it does, a document that was
    // hidden stays so, gets no frames, and a dialog closing in it blocks the page under it for good.
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidChangeOcclusionStateNotification object:driven];
    [NSNotificationCenter.defaultCenter postNotificationName:driven.keyWindow ? NSWindowDidBecomeKeyNotification : NSWindowDidResignKeyNotification object:driven];
    done(token, @YES, nil);
}

static BOOL focused(NSView *view) {
    NSResponder *first = view.window.firstResponder;
    return [first isKindOfClass:NSView.class] && [(NSView *)first isDescendantOf:view];
}

// The window as the drive sees it. Boxes are in points from the top left of the shell.
void cfDriveViews(void *window, uintptr_t token) {
    NSWindow *win = (__bridge NSWindow *)window;
    WKWebView *shell = cfShotWebView(win.contentView);
    NSMutableArray *pages = [NSMutableArray array];
    for (WKWebView *page in pagesOf(win)) {
        NSRect box = [page convertRect:page.bounds toView:shell];
        [pages addObject:@{
            @"id":[page valueForKey:@"pageID"], @"url":page.URL.absoluteString ?: @"", @"zoom":@(page.pageZoom),
            @"x":@(NSMinX(box)), @"y":@(NSMinY(box)), @"w":@(NSWidth(box)), @"h":@(NSHeight(box)),
            @"hidden":@(page.hidden), @"blocked":[page valueForKey:@"blocked"], @"keyboard":@(focused(page)),
        }];
    }
    NSMutableArray *dialogs = [NSMutableArray array];
    for (WKWebView *dialog in dialogsOf(win)) {
        NSRect box = [dialog convertRect:dialog.bounds toView:shell];
        [dialogs addObject:@{
            @"id":dialogID(dialog), @"x":@(NSMinX(box)), @"y":@(NSMinY(box)), @"w":@(NSWidth(box)), @"h":@(NSHeight(box)),
            // Out of sight until drawn, and while one of the app's dialogs is over it: it takes no input.
            @"hidden":@((BOOL)(dialog.hidden || dialog.alphaValue < 0.01)), @"keyboard":@(focused(dialog)),
        }];
    }
    done(token, @{@"zoom":@(shell.pageZoom), @"key":@(win.keyWindow), @"focus":simulated ? @"simulated" : @"real", @"keyboard":@(focused(shell)), @"sheet":@((BOOL)(win.attachedSheet != nil)), @"pages":pages, @"dialogs":dialogs}, nil);
}

static void evalIn(WKWebView *view, WKFrameInfo *frame, NSString *js, uintptr_t token) {
    [view callAsyncJavaScript:js arguments:nil inFrame:frame inContentWorld:WKContentWorld.pageWorld
            completionHandler:^(id result, NSError *error) {
                done(token, error ? nil : result, error ? (error.userInfo[@"WKJavaScriptExceptionMessage"] ?: error.localizedDescription) : nil);
            }];
}

// js runs where the file's own script does. A page that is not trusted is a frame in its view's
// document (pageframe.html), and only WebKit's private frame tree names that frame from outside.
void cfDriveEval(void *window, const char *identifier, const char *script, uintptr_t token) {
    WKWebView *view = viewNamed((__bridge NSWindow *)window, [NSString stringWithUTF8String:identifier]);
    NSString *js = [NSString stringWithUTF8String:script];
    if (!view) {
        done(token, nil, @"the page has closed");
        return;
    }
    SEL frames = NSSelectorFromString(@"_frames:");
    // A dialog's document is its page's own window, with no frame of the page's file in it.
    BOOL dialog = [view isKindOfClass:NSClassFromString(@"CFDialogView")];
    if (!*identifier || dialog || [[view valueForKey:@"direct"] boolValue] || ![view respondsToSelector:frames]) {
        evalIn(view, nil, js, token);
        return;
    }
    ((void (*)(id, SEL, void (^)(id)))objc_msgSend)(view, frames, ^(id tree) {
        id file = [[tree valueForKey:@"childFrames"] firstObject];
        evalIn(view, [file valueForKey:@"info"], js, token);
    });
}

static NSEvent *eventFor(NSDictionary *in, NSWindow *win, WKWebView *shell) {
    NSString *type = in[@"type"];
    NSEventModifierFlags flags = [in[@"flags"] unsignedIntegerValue];
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    if ([type isEqual:@"keyDown"] || [type isEqual:@"keyUp"] || [type isEqual:@"flags"]) {
        NSEventType kind = [type isEqual:@"keyDown"] ? NSEventTypeKeyDown : [type isEqual:@"keyUp"] ? NSEventTypeKeyUp : NSEventTypeFlagsChanged;
        // A sheet has the keyboard while it is open.
        return [NSEvent keyEventWithType:kind location:NSZeroPoint modifierFlags:flags timestamp:now
                            windowNumber:(NSApp.keyWindow ?: win).windowNumber context:nil characters:in[@"chars"]
             charactersIgnoringModifiers:in[@"plain"] isARepeat:[in[@"repeat"] boolValue] keyCode:[in[@"code"] unsignedShortValue]];
    }
    NSPoint at = [shell convertPoint:NSMakePoint([in[@"x"] doubleValue], [in[@"y"] doubleValue]) toView:nil];
    if ([type isEqual:@"wheel"]) {
        // AppKit makes no wheel events. One made here is never posted to the system. Which window
        // it is in, and where, has no public name: without both it has no window and is dropped.
        void (*setLocation)(CGEventRef, CGPoint) = dlsym(RTLD_DEFAULT, "CGEventSetWindowLocation");
        if (!setLocation) return nil;
        const CGEventField ownWindow = 51;
        CGEventRef cg = CGEventCreateScrollWheelEvent2(NULL, kCGScrollEventUnitPixel, 2, -[in[@"dy"] intValue], -[in[@"dx"] intValue], 0);
        CGEventSetIntegerValueField(cg, ownWindow, win.windowNumber);
        setLocation(cg, CGPointMake(at.x, NSHeight(win.frame) - at.y));
        CGEventSetFlags(cg, (CGEventFlags)flags);
        NSEvent *event = [NSEvent eventWithCGEvent:cg];
        CFRelease(cg);
        return event;
    }
    NSDictionary *kinds = @{@"move":@(NSEventTypeMouseMoved), @"down":@(NSEventTypeLeftMouseDown), @"up":@(NSEventTypeLeftMouseUp),
                            @"rightDown":@(NSEventTypeRightMouseDown), @"rightUp":@(NSEventTypeRightMouseUp)};
    return [NSEvent mouseEventWithType:[kinds[type] unsignedIntegerValue] location:at modifierFlags:flags timestamp:now
                          windowNumber:win.windowNumber context:nil eventNumber:0
                            clickCount:[in[@"clicks"] integerValue] pressure:[type hasSuffix:@"own"] ? 1 : 0];
}

// Posts the events behind each other on the app's own queue, as the window server does with a
// user's, so monitors and hit testing see them. Done once the app has taken the last one and
// each page on screen has answered after it.
static void post(NSWindow *win, NSArray *events, uintptr_t token) {
    WKWebView *shell = cfShotWebView(win.contentView);
    NSMutableArray<NSEvent *> *made = [NSMutableArray array];
    for (NSDictionary *in in events) {
        NSEvent *event = eventFor(in, win, shell);
        if (!event) {
            done(token, nil, @"this macOS does not let the app make that event");
            return;
        }
        [made addObject:event];
    }
    BOOL keys = NO;
    for (NSEvent *event in made) keys |= event.type == NSEventTypeKeyDown || event.type == NSEventTypeKeyUp || event.type == NSEventTypeFlagsChanged;
    if (keys && simulated && !nameKeyWindow(win)) {
        done(token, nil, @"this macOS gives a key only to a window it has as key itself: with the window behind, keys need `focus real`");
        return;
    }
    __block id monitor = nil;
    monitor = [[NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskApplicationDefined handler:^NSEvent *(NSEvent *event) {
        if (event.data1 != (NSInteger)token) return event;
        [NSEvent removeMonitor:monitor];
        [monitor release];
        dispatch_group_t answers = dispatch_group_create();
        for (WKWebView *view in [pagesOf(win) arrayByAddingObject:shell]) {
            if (view.hidden) continue;
            dispatch_group_enter(answers);
            [view evaluateJavaScript:@"0" completionHandler:^(id result, NSError *error) { dispatch_group_leave(answers); }];
        }
        dispatch_group_notify(answers, dispatch_get_main_queue(), ^{ done(token, @YES, nil); });
        dispatch_release(answers);
        return nil;
    }] retain];
    for (NSEvent *event in made) [NSApp postEvent:event atStart:NO];
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0
                                       timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:win.windowNumber
                                         context:nil subtype:0 data1:(NSInteger)token data2:0] atStart:NO];
}

// A page may act only in the key window (tellShell in pageview_darwin.m), so the window is first
// brought forward if it is not the one the user's keyboard is in.
static void whenKey(NSWindow *win, int tries, void (^then)(BOOL)) {
    if (NSApp.active && NSApp.keyWindow) {
        then(YES);
        return;
    }
    if (tries == 0) {
        then(NO);
        return;
    }
    [NSApp activateIgnoringOtherApps:YES];
    [win makeKeyAndOrderFront:nil];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ whenKey(win, tries - 1, then); });
}

void cfDriveInput(void *window, const char *json, uintptr_t token) {
    NSWindow *win = (__bridge NSWindow *)window;
    NSArray *events = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:json length:strlen(json)] options:0 error:nil];
    whenKey(win, 20, ^(BOOL key) {
        if (key) post(win, events, token);
        else done(token, nil, @"macOS did not let the window come to the front: is the screen locked?");
    });
}

// The same from WebKit's own pictures of the views, which need no screen: the pages below, the
// shell above them, transparent where they are. No title bar, sheet or native menu is in it.
static void composeShot(NSWindow *win, NSString *path, uintptr_t token) {
    WKWebView *shell = cfShotWebView(win.contentView);
    NSMutableArray<WKWebView *> *views = [NSMutableArray array];
    for (WKWebView *page in pagesOf(win)) {
        if (!page.hidden) [views addObject:page];
    }
    [views addObject:shell];
    NSMapTable *pictures = [NSMapTable strongToStrongObjectsMapTable];
    __block NSString *why = nil;
    dispatch_group_t all = dispatch_group_create();
    for (WKWebView *view in views) {
        dispatch_group_enter(all);
        WKSnapshotConfiguration *config = [[[WKSnapshotConfiguration alloc] init] autorelease];
        [view takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
            if (image) [pictures setObject:image forKey:view];
            else why = [(error.localizedDescription ?: @"a view has no picture") copy];
            dispatch_group_leave(all);
        }];
    }
    dispatch_group_notify(all, dispatch_get_main_queue(), ^{
        if (why) {
            done(token, nil, why);
            return;
        }
        NSSize size = shell.bounds.size;
        CGFloat scale = win.backingScaleFactor;
        NSBitmapImageRep *rep = [[[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:(NSInteger)(size.width * scale)
            pixelsHigh:(NSInteger)(size.height * scale) bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
            colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:0 bitsPerPixel:0] autorelease];
        rep.size = size;
        [NSGraphicsContext saveGraphicsState];
        NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
        [win.backgroundColor setFill];
        NSRectFill((NSRect){NSZeroPoint, size});
        for (WKWebView *view in views) {
            NSRect box = [view convertRect:view.bounds toView:shell];
            if (shell.isFlipped) box.origin.y = size.height - NSMaxY(box);
            NSColor *canvas = view == shell ? nil : [view valueForKey:@"canvas"];
            if (canvas) {
                [canvas setFill];
                NSRectFill(box);
            }
            [[pictures objectForKey:view] drawInRect:box fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1];
        }
        [NSGraphicsContext restoreGraphicsState];
        NSError *failed = nil;
        NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        BOOL wrote = [png writeToFile:path options:NSDataWritingAtomic error:&failed];
        done(token, @YES, wrote ? nil : failed.localizedDescription ?: @"the picture could not be written");
    });
    dispatch_release(all);
}

// The window with its title bar, its pages and its sheet, as the window server has them. An app
// may have the pictures of its own windows without the user's consent (SCShareableContent.h).
// The quit Apple event to the app's own pid, sent after this call returns: with a reason as macOS
// sends one at the end of a session, which applicationShouldTerminate: then sees (terminate_darwin.go).
// AppKit handles an event the app sends itself inside the send, and a held quit waits there: it
// is sent from the run loop, as macOS's comes, and not from a block of the main dispatch queue,
// which would wait with it, and the drive's own answers behind it.
void cfDriveQuit(uint32_t reason) {
    CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
        NSAppleEventDescriptor *me = [NSAppleEventDescriptor descriptorWithProcessIdentifier:getpid()];
        NSAppleEventDescriptor *ev = [NSAppleEventDescriptor appleEventWithEventClass:kCoreEventClass eventID:kAEQuitApplication targetDescriptor:me returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID];
        if (reason != 0) [ev setAttributeDescriptor:[NSAppleEventDescriptor descriptorWithEnumCode:reason] forKeyword:kAEQuitReason];
        NSError *err = nil;
        if (![ev sendEventWithOptions:NSAppleEventSendNoReply timeout:kAEDefaultTimeout error:&err]) NSLog(@"gui-drive quit: %@", err);
    });
    CFRunLoopWakeUp(CFRunLoopGetMain());
}

void cfDriveShot(void *window, const char *file, uintptr_t token) {
    NSWindow *win = (__bridge NSWindow *)window;
    CGWindowID number = (CGWindowID)win.windowNumber;
    NSString *path = [NSString stringWithUTF8String:file];
    if (simulated) {
        composeShot(win, path, token);
        return;
    }
    if (@available(macOS 14.4, *)) {
        [SCShareableContent getCurrentProcessShareableContentWithCompletionHandler:^(SCShareableContent *content, NSError *error) {
            SCWindow *own = nil;
            for (SCWindow *each in content.windows) {
                if (each.windowID == number) own = each;
            }
            if (!own) {
                done(token, nil, error.localizedDescription ?: @"the window is not on screen");
                return;
            }
            SCContentFilter *filter = [[[SCContentFilter alloc] initWithDesktopIndependentWindow:own] autorelease];
            SCStreamConfiguration *config = [[[SCStreamConfiguration alloc] init] autorelease];
            config.width = (size_t)(NSWidth(filter.contentRect) * filter.pointPixelScale);
            config.height = (size_t)(NSHeight(filter.contentRect) * filter.pointPixelScale);
            config.showsCursor = NO;
            config.ignoreShadowsSingleWindow = YES;
            [SCScreenshotManager captureImageWithFilter:filter configuration:config completionHandler:^(CGImageRef image, NSError *failed) {
                NSBitmapImageRep *rep = image ? [[[NSBitmapImageRep alloc] initWithCGImage:image] autorelease] : nil;
                NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                if (!png) done(token, nil, failed.localizedDescription ?: @"the window has no picture");
                else if (![png writeToFile:path options:NSDataWritingAtomic error:&failed]) done(token, nil, failed.localizedDescription);
                else done(token, @YES, nil);
            }];
        }];
    } else {
        done(token, nil, @"a picture of the window needs macOS 14.4");
    }
}

// A run of the window's frames as the window server puts its views together, for what moves across
// views of their own (a toast of the app's over a page's dialog): each frame the window server shows
// for `seconds`, of the window's region (x, y, w, h) in points from its content's top left, one PNG to
// a frame (frame-000.png, ...) in dir, written once the run is over. As the window's pictures above, an
// app may have them of its own windows, behind others too, without the user's consent.
API_AVAILABLE(macos(14.4))
@interface CFDriveFrames : NSObject <SCStreamOutput, SCStreamDelegate>
@property(retain) NSMutableArray *frames;
@property(retain) SCStream *stream;
@end
@implementation CFDriveFrames
- (void)dealloc {
    [_frames release];
    [_stream release];
    [super dealloc];
}
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)buffer ofType:(SCStreamOutputType)type {
    if (type != SCStreamOutputTypeScreen || !CMSampleBufferIsValid(buffer)) return;
    // Only the frames with something new: the server sends an idle one where nothing changed.
    CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(buffer, NO);
    if (attachments && CFArrayGetCount(attachments) > 0) {
        NSDictionary *info = (__bridge NSDictionary *)CFArrayGetValueAtIndex(attachments, 0);
        NSNumber *status = info[SCStreamFrameInfoStatus];
        if (status && status.integerValue != SCFrameStatusComplete) return;
    }
    CVImageBufferRef pixels = CMSampleBufferGetImageBuffer(buffer);
    if (!pixels) return;
    CIImage *image = [CIImage imageWithCVImageBuffer:pixels];
    CIContext *context = [CIContext contextWithOptions:nil];
    CGImageRef copy = [context createCGImage:image fromRect:image.extent];
    if (!copy) return;
    NSBitmapImageRep *rep = [[[NSBitmapImageRep alloc] initWithCGImage:copy] autorelease];
    CGImageRelease(copy);
    double at = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(buffer));
    @synchronized(self) { [self.frames addObject:@[ @(at), rep ]]; }
}
@end

void cfDriveFrames(void *window, const char *dirC, double x, double y, double w, double h, double seconds, uintptr_t token) {
    NSWindow *win = (__bridge NSWindow *)window;
    CGWindowID number = (CGWindowID)win.windowNumber;
    NSString *dir = [NSString stringWithUTF8String:dirC];
    if (@available(macOS 14.4, *)) {
        [SCShareableContent getCurrentProcessShareableContentWithCompletionHandler:^(SCShareableContent *content, NSError *error) {
            SCWindow *own = nil;
            for (SCWindow *each in content.windows) {
                if (each.windowID == number) own = each;
            }
            if (!own) {
                done(token, nil, error.localizedDescription ?: @"the window is not on screen");
                return;
            }
            SCContentFilter *filter = [[[SCContentFilter alloc] initWithDesktopIndependentWindow:own] autorelease];
            SCStreamConfiguration *config = [[[SCStreamConfiguration alloc] init] autorelease];
            CGFloat scale = filter.pointPixelScale;
            // The title band is in the window's picture: the content starts below it.
            CGFloat band = NSHeight(filter.contentRect) - NSHeight(win.contentView.bounds);
            config.sourceRect = CGRectMake(x, y + MAX(0, band), w, h);
            config.width = (size_t)(w * scale);
            config.height = (size_t)(h * scale);
            config.minimumFrameInterval = CMTimeMake(1, 120);
            config.queueDepth = 8;
            config.showsCursor = NO;
            config.ignoreShadowsSingleWindow = YES;
            CFDriveFrames *run = [[CFDriveFrames alloc] init];
            run.frames = [NSMutableArray array];
            run.stream = [[[SCStream alloc] initWithFilter:filter configuration:config delegate:run] autorelease];
            NSError *failed = nil;
            dispatch_queue_t queue = dispatch_queue_create("cf.drive.frames", DISPATCH_QUEUE_SERIAL);
            if (![run.stream addStreamOutput:run type:SCStreamOutputTypeScreen sampleHandlerQueue:queue error:&failed]) {
                done(token, nil, failed.localizedDescription ?: @"no stream of the window");
                [run release];
                return;
            }
            [run.stream startCaptureWithCompletionHandler:^(NSError *startFailed) {
                if (startFailed) {
                    done(token, nil, startFailed.localizedDescription);
                    [run release];
                    return;
                }
                dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
                    [run.stream stopCaptureWithCompletionHandler:^(NSError *stopFailed) {
                        dispatch_async(queue, ^{
                            NSArray *frames;
                            @synchronized(run) { frames = [[run.frames copy] autorelease]; }
                            [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
                            NSMutableArray *times = [NSMutableArray array];
                            double first = frames.count ? [frames[0][0] doubleValue] : 0;
                            for (NSUInteger i = 0; i < frames.count; i++) {
                                NSData *png = [frames[i][1] representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                                [png writeToFile:[dir stringByAppendingPathComponent:[NSString stringWithFormat:@"frame-%03lu.png", (unsigned long)i]] atomically:YES];
                                [times addObject:@(round(([frames[i][0] doubleValue] - first) * 1000))];
                            }
                            done(token, @{ @"frames" : @(frames.count), @"ms" : times }, nil);
                            [run release];
                        });
                    }];
                });
            }];
        }];
    } else {
        done(token, nil, @"a run of frames needs macOS 14.4");
    }
}
