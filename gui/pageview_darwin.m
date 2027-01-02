#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>
#import <QuartzCore/QuartzCore.h>

// Both views of the offscreen window need animation frames for a shot.
BOOL cfIgnoreOcclusion(WKWebView *view) {
    SEL occlusion = NSSelectorFromString(@"_setWindowOcclusionDetectionEnabled:");
    if (![view respondsToSelector:occlusion]) return NO;
    ((void (*)(id, SEL, BOOL))objc_msgSend)(view, occlusion, NO);
    return YES;
}

extern void *cfPluginAsset(const char *path, size_t *size);

static WKContentWorld *pluginWorld(void) {
    return [WKContentWorld worldWithName:@"CFPluginHost"];
}

// Impose an opaque origin on the main document with a response header.
// A meta element cannot apply sandbox. The SDK adds its resource CSP.
@interface CFDirectDocument : NSObject <WKURLSchemeHandler>
@property(copy) NSString *html;
@property(copy) NSString *documentURL;
@property(copy) NSString *previewID;
// A plugin's page, which may open the windows of its dialogs (dialogs below).
@property BOOL dialogs;
@end

@implementation CFDirectDocument
- (void)dealloc {
    [_html release];
    [_documentURL release];
    [_previewID release];
    [super dealloc];
}

- (void)webView:(WKWebView *)view startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURL *url = task.request.URL;
    if (![url.absoluteString isEqual:self.documentURL] || !self.html) {
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorFileDoesNotExist userInfo:nil]];
        return;
    }
    NSData *bytes = [self.html dataUsingEncoding:NSUTF8StringEncoding];
    self.html = nil;
    NSDictionary *headers = @{
        @"Content-Type":@"text/html; charset=utf-8",
        // A page that may open its dialogs' windows has an origin of its own (allow-same-origin: its
        // host is its document's id, so no two pages share one), to reach the document of the window
        // it opens, and may ask to open one at all (allow-popups). The window answers only the one
        // that the shell expects (createWebViewWithConfiguration:).
        @"Content-Security-Policy":self.dialogs ? @"sandbox allow-scripts allow-popups allow-same-origin; frame-src 'none'; object-src 'none'"
                                                : @"sandbox allow-scripts; frame-src 'none'; object-src 'none'",
        @"Referrer-Policy":@"no-referrer",
        @"Cache-Control":@"no-store",
    };
    NSHTTPURLResponse *response = [[[NSHTTPURLResponse alloc] initWithURL:url statusCode:200 HTTPVersion:@"HTTP/1.1" headerFields:headers] autorelease];
    [task didReceiveResponse:response];
    [task didReceiveData:bytes];
    [task didFinish];
}

- (void)webView:(WKWebView *)view stopURLSchemeTask:(id<WKURLSchemeTask>)task {}
@end

// One handler per page. A URL looks up an immutable asset in this package,
// never a path on disk. No handler is installed in Wails or file viewers.
@interface CFPackageFiles : NSObject <WKURLSchemeHandler>
@property(copy) NSDictionary *files;
@property NSUInteger missed;
@end

static void tellMissing(WKWebView *view, NSString *url);

@implementation CFPackageFiles
- (void)dealloc {
    [_files release];
    [super dealloc];
}

- (void)webView:(WKWebView *)view startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURL *url = task.request.URL;
    NSString *path = url.path;
    NSString *mime = nil;
    NSData *bytes = nil;
    if ([url.scheme isEqual:@"cf-sdk"] && [url.host isEqual:@"v1"] && path) {
        size_t size = 0;
        void *body = cfPluginAsset(path.UTF8String, &size);
        if (body) bytes = [NSData dataWithBytesNoCopy:body length:size freeWhenDone:YES];
        mime = [path hasSuffix:@".css"] ? @"text/css" : [path hasSuffix:@".woff2"] ? @"font/woff2" : @"text/javascript";
    } else if ([url.scheme isEqual:@"cf-package"] && [url.host isEqual:@"bundle"] && [path hasPrefix:@"/ui/"]) {
        NSDictionary *asset = self.files[[path substringFromIndex:1]];
        if (asset) bytes = [[[NSData alloc] initWithBase64EncodedString:asset[@"data"] options:0] autorelease];
        mime = asset[@"mime"];
    }
    if (!bytes) {
        // Script in the page only learns that its own file did not load, never which file
        // that one imports is missing.
        if (self.missed++ < 100) tellMissing(view, url.absoluteString);
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorFileDoesNotExist userInfo:nil]];
        return;
    }
    NSDictionary *headers = @{@"Content-Type":mime, @"Access-Control-Allow-Origin":@"*", @"Cache-Control":@"no-store"};
    NSHTTPURLResponse *response = [[[NSHTTPURLResponse alloc] initWithURL:url statusCode:200 HTTPVersion:@"HTTP/1.1" headerFields:headers] autorelease];
    [task didReceiveResponse:response];
    [task didReceiveData:bytes];
    [task didFinish];
}

- (void)webView:(WKWebView *)view stopURLSchemeTask:(id<WKURLSchemeTask>)task {
    // Served synchronously from memory.
}
@end

// Wails draws the entire shell in one WKWebView. A page owns a second one
// immediately BELOW it. Do not give it Wails' scheme, handlers, preferences
// or website data store.
@interface CFPageView : WKWebView
@property(copy) NSString *pageID;
@property(retain) NSDictionary *mount;
@property(retain) NSArray *exclusions;
@property BOOL blocked;
// The window is handing the keyboard back to it as its dialog closes, while the shell still blocks it.
@property BOOL handing;
// Laid out but unseen, behind the page that stands in for it until it has drawn (standIn.ts).
// Neither view moves above the other for that.
@property BOOL held;
// A reused view with a new document on its way: unseen until that is ready.
@property BOOL unready;
@property BOOL entered;
@property BOOL direct;
@property BOOL allowInitialLoad;
@property(copy) NSString *packageSession;
@property(retain) CFDirectDocument *source;
@property BOOL recycled;
// A started view with an empty document, which the next page of a package goes to instead of
// starting one (spareDocument.ts). Not once its process has ended.
@property BOOL spare;
@property(retain) CFPackageFiles *packageFiles;
@property NSTimeInterval lastInput;
// The last key press that went to it. Unlike lastInput it stays when the page is hidden: what
// was typed in it just before stays loaded (pageCache.ts).
@property NSTimeInterval lastKey;
@property(assign) NSWindow *credentialSheet;
@property uintptr_t credentialToken;
@property BOOL darkScheme;
@property(retain) NSColor *canvas;
// May put an element in full screen (NativePage's fullscreen), and is watched for it.
@property BOOL fullscreenable;
// The layout that came while it was in WebKit's full-screen window, for when it is back.
@property(retain) NSDictionary *laidOut;
// Where the app placed it last, for when WebKit's quick close leaves it in no window.
@property NSRect placed;
// The times it has come back from full screen, and whether the window has asked it to leave since
// the last (endFullscreen:).
@property NSUInteger fullscreenExits;
@property BOOL leaving;
// What puts it back in the app's window after WebKit's quick close (closeFullscreen:), once it is in
// no window, until it is back. It holds the page until rehome: or closePage: clears it, so that
// what is queued never runs on a page that has gone.
@property(copy) void (^lost)(void);
// The keys of the dialogs' windows that the shell said this page may open, oldest first, each with
// when it stops being good; and the windows it has open, in the order they opened.
@property(retain) NSMutableArray<NSArray *> *expected;
@property(retain) NSMutableArray *dialogs;
- (void)cancelCredential;
- (void)paintCanvas:(NSString *)surface;
@end

static BOOL hasKeyboard(NSView *view);
static void deliver(CFPageView *view, NSDictionary *packet);

// cfTrimPageMenu takes items out of WebKit's own menu on a right click in a page. It keeps what
// works on the text, a link or an image where it is (Copy, Copy Link, Look Up, Translate, Share,
// Speech, the spelling and media items). What would reload the page, navigate it, open a window
// or download goes: a page is a document of the app, which does each of those its own way or not
// at all, and the navigation guard (navguard_darwin.go) would refuse most of them without a word.
// By the items' identifiers, which WebKit gives (WKMenuItemIdentifier...): an item it adds later
// stays until it is named here. Separators are tidied where items between them went.
void cfTrimPageMenu(NSMenu *menu) {
    static NSSet<NSString *> *gone;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        gone = [[NSSet alloc] initWithArray:@[
            @"WKMenuItemIdentifierReload", @"WKMenuItemIdentifierGoBack", @"WKMenuItemIdentifierGoForward",
            @"WKMenuItemIdentifierOpenLink", @"WKMenuItemIdentifierOpenLinkInNewWindow",
            @"WKMenuItemIdentifierOpenImageInNewWindow", @"WKMenuItemIdentifierOpenMediaInNewWindow",
            @"WKMenuItemIdentifierOpenFrameInNewWindow", @"WKMenuItemIdentifierDownloadLinkedFile",
            @"WKMenuItemIdentifierDownloadImage", @"WKMenuItemIdentifierDownloadMedia",
        ]];
    });
    for (NSMenuItem *item in [[menu.itemArray copy] autorelease]) {
        if (item.identifier && [gone containsObject:item.identifier]) [menu removeItem:item];
    }
    // No separator first, last or after another, where the items between them went.
    BOOL afterItem = NO;
    for (NSMenuItem *item in [[menu.itemArray copy] autorelease]) {
        if (!item.isSeparatorItem) {
            afterItem = YES;
        } else if (!afterItem) {
            [menu removeItem:item];
        } else {
            afterItem = NO;
        }
    }
    NSMenuItem *last = menu.itemArray.lastObject;
    if (last.isSeparatorItem) [menu removeItem:last];
}

// While a video in a page's full screen is paused, WebKit hands its frame to macOS' image analysis
// for Live Text (WebFullScreenManager's text recognition for the main video, 250 ms after the
// pause) and puts VisionKit's overlay, VKCImageAnalysisOverlayView, over the whole web view. Where
// the frame has no text, that overlay still takes the clicks on macOS 27.2, so the player's own
// controls over the video get none: Play, Exit full screen, the scrubber, the volume. Nothing turns
// the analysis off: the page client answers yes on the Mac
// (PageClientImpl::isTextRecognitionInFullscreenVideoEnabled), the TextRecognitionInVideosEnabled
// preference is not read on that way, and the video it takes is any page's largest. So while the
// page is in full screen, what lands on that overlay goes to the page itself: clicks, the cursor
// and the wheel. Lost with it: selecting the text of a paused frame, its data detectors, and
// VisionKit's Live Text button. This can go once a paused video's controls in full screen take a
// click without it. The class is looked up by its name: a macOS without it changes nothing here.
Class cfImageAnalysisOverlay(void) { return NSClassFromString(@"VKCImageAnalysisOverlayView"); }

// The view that takes what lands on hit in page: page itself when hit lies in an overlay of class
// overlay that lies in page, and page is in full screen; hit otherwise.
NSView *cfPageHit(NSView *page, NSView *hit, BOOL fullscreen, Class overlay) {
    if (!fullscreen || !overlay) return hit;
    BOOL over = NO;
    for (NSView *view = hit; view; view = view.superview) {
        if (view == page) return over ? page : hit;
        over = over || [view isKindOfClass:overlay];
    }
    return hit;
}

static NSView *cfKeyboardBack(NSWindow *win);

// Whether view, asked to take the keyboard, takes it. A page under a layer of the app's (a dialog,
// the palette: its layout says blocked) does not by itself: a focus() in its document makes WebKit
// make it first responder, and the keys meant for the layer went to the page under it. A menu in the
// page does that as it closes, giving its button the focus back a moment after its item opened one of
// the app's dialogs. AppKit has had the view that had the keyboard resign by then: once AppKit is
// done, the keyboard goes to back's view (the shell), unless something took it meanwhile. The shell
// gives the page the keyboard back once nothing blocks it (`return`). Under the page's own dialog, back
// is that dialog's window.
BOOL cfMayTakeKeyboard(NSView *view, BOOL blocked, NSView *(*back)(NSWindow *)) {
    if (!blocked) return YES;
    NSWindow *win = view.window;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!win || (win.firstResponder != win && win.firstResponder != nil)) return;
        NSView *to = back(win);
        if (to) [win makeFirstResponder:to];
    });
    return NO;
}

@implementation CFPageView
- (NSView *)hitTest:(NSPoint)point {
    return cfPageHit(self, [super hitTest:point], self.fullscreenState != WKFullscreenStateNotInFullscreen, cfImageAnalysisOverlay());
}

- (BOOL)becomeFirstResponder {
    return cfMayTakeKeyboard(self, self.blocked && !self.handing, cfKeyboardBack) && [super becomeFirstResponder];
}

// The keyboard went from the page to something else in the window: the page hears that it lost it to
// the app (pageHost.js), and its popovers close, as one in the app does then (components/ui/popover.tsx).
// The user going to another app takes the window's key status and leaves the page first responder, so
// nothing closes then. Nor once the page has left the window: it is closing.
- (BOOL)resignFirstResponder {
    BOOL resigned = [super resignFirstResponder];
    if (resigned && self.window.isKeyWindow) {
        // The next responder is made first once this has returned.
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.window.isKeyWindow && !hasKeyboard(self)) deliver(self, @{@"type":@"left"});
        });
    }
    return resigned;
}

// Draw the app's surface (#rrggbb) behind a direct document. Its own canvas is
// transparent, so the document needs no background on html, which would stop
// one on body from filling the view (internal/preview/paint.go).
- (void)paintCanvas:(NSString *)surface {
    unsigned rgb = 0;
    if (surface.length < 7 || ![surface hasPrefix:@"#"] ||
        ![[NSScanner scannerWithString:[surface substringWithRange:NSMakeRange(1, 6)]] scanHexInt:&rgb]) return;
    if (!self.canvas) {
        @try {
            [self setValue:@NO forKey:@"drawsBackground"];
        } @catch (NSException *exception) {
            return;
        }
    }
    self.canvas = [NSColor colorWithSRGBRed:(rgb >> 16 & 0xff) / 255.0 green:(rgb >> 8 & 0xff) / 255.0
                                       blue:(rgb & 0xff) / 255.0 alpha:1];
    self.needsDisplay = YES;
}

// WebKit resets the layer's color here.
- (void)updateLayer {
    [super updateLayer];
    if (self.canvas) self.layer.backgroundColor = self.canvas.CGColor;
}

- (void)cancelCredential {
    if (self.credentialSheet.sheetParent) {
        [self.credentialSheet.sheetParent endSheet:self.credentialSheet returnCode:NSModalResponseCancel];
    }
}

// A modal in the shell covers a sibling WKWebView. WebKit exposes a
// remote accessibility subtree even if the enclosing view is AXHidden.
- (NSArray *)accessibilityChildren {
    return self.blocked || self.hidden ? @[] : [super accessibilityChildren];
}

// WebKit's own menu, trimmed as it opens (cfTrimPageMenu, above).
- (void)willOpenMenu:(NSMenu *)menu withEvent:(NSEvent *)event {
    [super willOpenMenu:menu withEvent:event];
    cfTrimPageMenu(menu);
}

- (void)dealloc {
    [_pageID release];
    [_packageSession release];
    [_source release];
    [_packageFiles release];
    [_mount release];
    [_exclusions release];
    [_canvas release];
    [_laidOut release];
    [_lost release];
    [_expected release];
    [_dialogs release];
    [super dealloc];
}

// The next turn: WebKit's window lets the view go as it is itself released.
- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    void (^lost)(void) = self.lost;
    if (!self.window && lost) dispatch_async(dispatch_get_main_queue(), lost);
}
@end

// The window that a plugin's page opened for one of its dialogs (pagelib/dialog.tsx). Its document is
// the page's own: the page draws into it with a React portal from its own script, so that state, data
// and calls stay in the one page. It has no bridge of its own, opens nothing and goes nowhere. It lies
// above the shell over the whole app, transparent, and its document draws the dialog's frame and
// content; the shell draws the dim under it, beneath its toasts (components/plugin/PageDialogs.tsx).
// It is out of sight until its document says it has drawn it at its size and the dim is on screen,
// and while one of the app's own dialogs is over it (layoutDialog:).
@interface CFDialogView : WKWebView
@property(copy) NSString *key;
@property(assign) CFPageView *owner;
// On screen and on top: it has the keyboard, and takes it again as it comes back on top.
@property BOOL onTop;
// Where the app draws over it (a toast), in its own coordinates (layoutDialog:): there it draws
// nothing and hears nothing, and the app's view under it has the press. Each is {rect: NSValue,
// radius: NSNumber}, rounded as what floats there.
@property(nonatomic, retain) NSArray<NSDictionary *> *holes;
- (BOOL)holeAt:(NSPoint)point;
@end

@implementation CFDialogView
- (void)dealloc {
    [_key release];
    [_holes release];
    [super dealloc];
}

// point in its superview's coordinates.
- (BOOL)holeAt:(NSPoint)point {
    NSPoint local = [self convertPoint:point fromView:self.superview];
    // A rounded hole takes its corners' presses too: they are the floating thing's margin.
    for (NSDictionary *hole in self.holes) {
        if (NSPointInRect(local, [hole[@"rect"] rectValue])) return YES;
    }
    return NO;
}

// Out of sight, it takes no press: what is under it (the app's dialog over it) does. Nor in a hole,
// where the press goes to the app's view under it; and WebKit hands its document no pointer move
// where its view is not what the window hits (measured: pagedialog_darwin_test.go).
- (NSView *)hitTest:(NSPoint)point {
    return self.hidden || self.alphaValue < 0.01 || [self holeAt:point] ? nil : [super hitTest:point];
}

// Its document draws nothing in a hole: a mask of its bounds less the holes lets the app's view show
// through there, above the dialog's backdrop. The holes are taken away as one union: toasts stack
// over each other, and where two holes overlap an even-odd path would draw the dialog again. The
// corners are rounded as the toast's, as nothing under it draws the dim.
- (void)cutHoles {
    if (!self.holes.count) {
        self.layer.mask = nil;
        return;
    }
    CGMutablePathRef cut = CGPathCreateMutable();
    for (NSDictionary *hole in self.holes) {
        CGRect rect = [self convertRectToLayer:[hole[@"rect"] rectValue]];
        CGFloat radius = MAX(0, MIN([hole[@"radius"] doubleValue], MIN(CGRectGetWidth(rect), CGRectGetHeight(rect)) / 2));
        CGPathAddRoundedRect(cut, NULL, rect, radius, radius);
    }
    CGPathRef bounds = CGPathCreateWithRect(self.layer.bounds, NULL);
    // Non-zero winding over the holes, all drawn the same way round, is their union.
    CGPathRef path = CGPathCreateCopyBySubtractingPath(bounds, cut, false);
    CGPathRelease(bounds);
    CGPathRelease(cut);
    CAShapeLayer *mask = [CAShapeLayer layer];
    mask.frame = self.layer.bounds;
    mask.path = path;
    CGPathRelease(path);
    self.layer.mask = mask;
}

- (void)setHoles:(NSArray<NSDictionary *> *)holes {
    if ([holes isEqual:_holes] || (!holes.count && !_holes.count)) return;
    [_holes release];
    _holes = [holes copy];
    [self cutHoles];
}

- (void)setFrameSize:(NSSize)size {
    [super setFrameSize:size];
    [self cutHoles];
}

- (NSArray *)accessibilityChildren {
    return self.hidden || self.alphaValue < 0.01 ? @[] : [super accessibilityChildren];
}

- (void)willOpenMenu:(NSMenu *)menu withEvent:(NSEvent *)event {
    [super willOpenMenu:menu withEvent:event];
    cfTrimPageMenu(menu);
}
@end

static char fullscreenContext;

// A non-drawing view above the shell. Hit testing happens entirely in AppKit:
// a slow page can't hold the main thread up waiting for a script reply.
@interface CFPageRouter : NSView <WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate>
@property(assign) WKWebView *shell;
@property BOOL capture;
@property(copy) NSString *document;
@property(copy) NSString *directScript;
// The way out of full screen that the window runs in a page (pagefullscreen.js).
@property(copy) NSString *fullscreenExit;
@property(retain) NSMutableDictionary<NSString *, CFPageView *> *pages;
@property(retain) CFPageView *handoff;
@property(retain) id monitor;
@property(retain) WKWebsiteDataStore *pageStore;
@property NSTimeInterval tabAt;
// The key presses the monitor saw in the last seconds, as [time, key] (firstKeyDown:).
@property(retain) NSMutableArray<NSArray *> *keyDowns;
@property BOOL tabBackwards;
// The page whose tab was told that cmd is held alone in it (hold:), until that ends.
@property(copy) NSString *holdID;
@property(retain) id resigned;
@end

static BOOL hasKeyboard(NSView *view) {
    NSResponder *first = view.window.firstResponder;
    return [first isKindOfClass:[NSView class]] && [(NSView *)first isDescendantOf:view];
}

// The page's dialog that has the keyboard, if one has.
static CFDialogView *dialogKeyboard(CFPageView *page) {
    for (CFDialogView *dialog in page.dialogs) {
        if (hasKeyboard(dialog)) return dialog;
    }
    return nil;
}

// What is typed in a page's dialog is typed in the page: the dialog is the page's own document.
static BOOL pageKeyboard(CFPageView *page) {
    return hasKeyboard(page) || dialogKeyboard(page) != nil;
}

static NSRect boundsOf(NSDictionary *box, CGFloat zoom) {
    return NSMakeRect([box[@"x"] doubleValue] * zoom, [box[@"y"] doubleValue] * zoom,
                      [box[@"w"] doubleValue] * zoom, [box[@"h"] doubleValue] * zoom);
}

// What the shell hears of a page's full screen: on while WebKit's window has it, going in or out,
// off once it is back. on is a BOOL so that the shell gets true or false (NativePage's windowed
// waits for true): a comparison boxed as it is would be an int, which reaches script as 1.
NSDictionary *cfFullscreenPacket(WKFullscreenState state) {
    BOOL on = state != WKFullscreenStateNotInFullscreen;
    return @{@"type":@"fullscreen", @"on":@(on)};
}

// Runs the window's way out of full screen (pagefullscreen.js) in the page's isolated world.
void cfExitFullscreen(WKWebView *page, NSString *script, void (^done)(void)) {
    [page callAsyncJavaScript:script arguments:nil inFrame:nil inContentWorld:pluginWorld()
            completionHandler:^(id result, NSError *error) { if (done) done(); }];
}

// Values travel as structured arguments, never concatenated JavaScript.
static void deliver(CFPageView *view, NSDictionary *packet) {
    if ([packet[@"type"] isEqual:@"theme"]) {
        view.darkScheme = [packet[@"scheme"] isEqual:@"dark"];
        if (view.direct) {
            view.appearance = [NSAppearance appearanceNamed:view.darkScheme ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
            [view paintCanvas:packet[@"background"]];
        }
    }
    [view callAsyncJavaScript:@"window.deliver(packet, url)"
                    arguments:@{@"packet": packet, @"url":view.source.documentURL ?: @""}
                      inFrame:nil inContentWorld:(view.direct ? pluginWorld() : WKContentWorld.pageWorld) completionHandler:nil];
}

@implementation CFPageRouter
- (void)dealloc {
    if (_monitor) [NSEvent removeMonitor:_monitor];
    if (_resigned) [NSNotificationCenter.defaultCenter removeObserver:_resigned];
    [_resigned release];
    [_holdID release];
    for (CFPageView *page in _pages.allValues) {
        if (page.fullscreenable) [page removeObserver:self forKeyPath:@"fullscreenState" context:&fullscreenContext];
    }
    [_monitor release];
    [_keyDowns release];
    [_handoff release];
    [_pageStore release];
    [_pages release];
    [_document release];
    [_directScript release];
    [_fullscreenExit release];
    [super dealloc];
}

- (CFPageView *)pageAt:(NSPoint)pt {
    if (self.pages.count == 0) return nil;
    for (CFPageView *page in self.pages.allValues) {
        if (page.hidden || page.blocked || !NSPointInRect(pt, page.frame)) continue;
        NSPoint local = [self.shell convertPoint:pt fromView:self.superview];
        if (!self.shell.isFlipped) local.y = NSHeight(self.shell.bounds) - local.y;
        for (NSDictionary *box in page.exclusions) {
            if (NSPointInRect(local, boundsOf(box, self.shell.pageZoom))) return nil;
        }
        return page;
    }
    return nil;
}

- (NSView *)hitTest:(NSPoint)point {
    // Returning nil leaves all the normal Wails views (including file drop)
    // in their original order. A transparent webview still eats mouse events.
    return [[self pageAt:point] hitTest:point];
}

- (void)tellShell:(CFPageView *)page packet:(NSDictionary *)packet {
    if (!page || self.pages[page.pageID] != page) return;
    // The app's frame of a page's own dialog blocks the page under it, and input in the dialog is the page's.
    // So is a page behind another tab while its dialog is on screen: its document is still the user's.
    BOOL present = !self.capture && page.entered && page.window.keyWindow &&
                   (dialogKeyboard(page) || (!page.hidden && !page.blocked && hasKeyboard(page)));
    // The real input that an action or a read of a direct page came just after. Which
    // others may follow it without one is the shell's to say (pageGesture.ts).
    NSTimeInterval press = 0;
    if (page.direct && [packet[@"input"] boolValue]) {
        present = present && page.lastInput > 0 && NSProcessInfo.processInfo.systemUptime - page.lastInput < 2;
        if (present) press = page.lastInput;
    }
    BOOL key = page.direct && page.lastKey > 0 && NSProcessInfo.processInfo.systemUptime - page.lastKey < 2;
    // A chord that the page's host saw the user press (pageHost.js, in the isolated world only a
    // direct page has), while a key went to this page just before: it runs in the app as a key
    // pressed there, where any other chord of a page runs only the few the app lets it (frameKeys.ts).
    BOOL chord = present && page.direct && [packet[@"chord"] boolValue] && page.lastKey > 0 &&
                 NSProcessInfo.processInfo.systemUptime - page.lastKey < 1;
    [self.shell callAsyncJavaScript:@"window.dispatchEvent(new CustomEvent('cf-page-view',{detail:{id,packet,present,press,key,chord}}))"
                          arguments:@{@"id":page.pageID, @"packet":packet, @"present":@(present), @"press":@(press), @"key":@(key), @"chord":@(chord)}
                            inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}

// cmd held alone shows the thread numbers (keys/jumpHold.ts), and the shell's document hears
// none of a page's keys: the window tells the tab of the page that has the keyboard when cmd goes
// down alone there, and when anything ends that. No page can send this packet itself.
- (void)hold:(CFPageView *)page {
    if ([self.holdID isEqual:page.pageID]) return;
    [self endHold];
    self.holdID = page.pageID;
    [self tellShell:page packet:@{@"type":@"hold", @"cmd":@YES}];
}

- (void)endHold {
    CFPageView *page = self.holdID ? self.pages[self.holdID] : nil;
    self.holdID = nil;
    if (page) [self tellShell:page packet:@{@"type":@"hold", @"cmd":@NO}];
}

// Whether the monitor sees this key press for the first time, not handed back by WebKit (watchInput).
- (BOOL)firstKeyDown:(NSEvent *)event {
    if (!self.keyDowns) self.keyDowns = [NSMutableArray array];
    NSTimeInterval at = event.timestamp;
    for (NSArray *seen in self.keyDowns) {
        if ([seen[0] doubleValue] == at && [seen[1] unsignedShortValue] == event.keyCode) return NO;
    }
    // A document answers within moments: older presses come back no more.
    [self.keyDowns filterUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(NSArray *seen, NSDictionary *bindings) {
        return at - [seen[0] doubleValue] < 5;
    }]];
    if (self.keyDowns.count >= 16) [self.keyDowns removeObjectAtIndex:0];
    [self.keyDowns addObject:@[@(at), @(event.keyCode)]];
    return YES;
}

- (void)watchInput {
    // User presence for bridge operations comes from real input. Taking
    // focus from script alone must not grant a page permission to act.
    __block CFPageRouter *router = self;
    self.monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown|NSEventMaskRightMouseDown|NSEventMaskOtherMouseDown|NSEventMaskKeyDown|NSEventMaskFlagsChanged
        handler:^NSEvent *(NSEvent *event) {
            // A page in WebKit's full-screen window has that window to itself: what is pressed there
            // is pressed in that page, as it would be here. Nothing of the app's shows there, ⌘'s
            // hold included.
            if (event.window != router.window) {
                CFPageView *full = nil;
                for (CFPageView *page in router.pages.allValues) {
                    if (page.fullscreenState != WKFullscreenStateNotInFullscreen && page.window == event.window) full = page;
                }
                if (!full) return event;
                [router endHold];
                router.tabAt = 0;
                if (event.type == NSEventTypeFlagsChanged) return event;
                if (event.type == NSEventTypeKeyDown) {
                    if (full.direct && hasKeyboard(full)) full.lastInput = full.lastKey = event.timestamp;
                    return event;
                }
                for (CFPageView *page in router.pages.allValues) page.entered = page == full;
                if (full.direct) full.lastInput = event.timestamp;
                [router tellShell:full packet:@{@"type":@"enter"}];
                return event;
            }
            if (event.type == NSEventTypeFlagsChanged) {
                NSEventModifierFlags mods = event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagShift |
                                                                   NSEventModifierFlagControl | NSEventModifierFlagOption);
                CFPageView *keyboard = nil;
                for (CFPageView *page in router.pages.allValues) {
                    if (hasKeyboard(page)) keyboard = page;
                }
                if (keyboard && mods == NSEventModifierFlagCommand) [router hold:keyboard];
                else [router endHold];
                return event;
            }
            [router endHold];
            if (event.type == NSEventTypeKeyDown) {
                // WebKit gives a key that its document left alone back to the app, for the menus, through
                // -[NSApplication sendEvent:], where AppKit calls this monitor again (WebViewImpl's
                // doneWithKeyEvent): the same event, its time and key, once its document has answered,
                // which may be after the next press. A second press or a repeat has a time of its own.
                if (![router firstKeyDown:event]) return event;
                NSEventModifierFlags held = event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl |
                                                                   NSEventModifierFlagOption);
                for (CFPageView *page in router.pages.allValues) {
                    if (page.direct && pageKeyboard(page)) page.lastInput = page.lastKey = event.timestamp;
                    CFDialogView *dialog = event.ARepeat ? nil : dialogKeyboard(page);
                    // Escape in a page's dialog goes to its document, which may hang and never see
                    // it: the shell hears it too and asks the page to answer (pageDialogHost.ts).
                    if (dialog && event.keyCode == 53 && !held) [router tellShell:page packet:@{@"type":@"dialog-escape", @"key":dialog.key}];
                    // The app's chords reach the app from a page's own document only, which a dialog's
                    // is not: the shell hears them from here and runs what runs over the dialog, ⌘W.
                    // Not the rest of what is typed, which is the page's alone.
                    else if (dialog && (held & (NSEventModifierFlagCommand | NSEventModifierFlagControl)))
                        [router tellShell:page packet:@{@"type":@"dialog-chord", @"key":dialog.key, @"press":@{
                            @"key":event.charactersIgnoringModifiers ?: @"",
                            @"metaKey":@((held & NSEventModifierFlagCommand) != 0), @"ctrlKey":@((held & NSEventModifierFlagControl) != 0),
                            @"altKey":@((held & NSEventModifierFlagOption) != 0), @"shiftKey":@((event.modifierFlags & NSEventModifierFlagShift) != 0)}}];
                }
                router.tabAt = event.keyCode == 48 && hasKeyboard(router.shell) ? event.timestamp : 0;
                router.tabBackwards = (event.modifierFlags & NSEventModifierFlagShift) != 0;
                return event;
            }
            router.tabAt = 0;
            NSPoint point = [router.superview convertPoint:event.locationInWindow fromView:nil];
            // A press in a page's dialog is a press in the page.
            CFDialogView *dialog = [router dialogAt:point];
            if (dialog) {
                for (CFPageView *page in router.pages.allValues) page.entered = page == dialog.owner;
                dialog.owner.lastInput = event.timestamp;
                return event;
            }
            // A press in a hole of the dialog on top is the app's (a toast's button), and the window gives
            // the app's view the keyboard for it. The dialog is modal: it has the keyboard back once the
            // press is over, unless it went.
            CFDialogView *top = [router topDialog];
            if (top && NSPointInRect(point, top.frame) && [top holeAt:point]) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (top.onTop && top.window && !hasKeyboard(top)) [top.window makeFirstResponder:top];
                });
                return event;
            }
            CFPageView *hit = [router pageAt:point];
            for (CFPageView *page in router.pages.allValues) page.entered = page == hit;
            if (hit.direct) hit.lastInput = event.timestamp;
            if (hit) [router tellShell:hit packet:@{@"type":@"enter"}];
            return event;
        }];
    // Another app takes the keyboard, and with it cmd's release.
    self.resigned = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidResignKeyNotification object:nil queue:nil
        usingBlock:^(NSNotification *note) { if (note.object == router.window) [router endHold]; }];
}

- (void)closePage:(CFPageView *)page {
    if (!page) return;
    // Its dialogs go with it, and the window expects none of its.
    for (CFDialogView *dialog in [[page.dialogs copy] autorelease]) [self closeDialog:dialog tell:YES];
    [page.expected removeAllObjects];
    if (page.fullscreenable) [page removeObserver:self forKeyPath:@"fullscreenState" context:&fullscreenContext];
    page.laidOut = nil;
    page.lost = nil;
    [page cancelCredential];
    if (hasKeyboard(page)) [self.window makeFirstResponder:self.shell];
    page.navigationDelegate = nil;
    [page.configuration.userContentController removeScriptMessageHandlerForName:@"pagePort"
        contentWorld:(page.direct ? pluginWorld() : WKContentWorld.pageWorld)];
    [page stopLoading];
    // In WebKit's full-screen window it goes once that has put it back here.
    if (page.fullscreenState != WKFullscreenStateNotInFullscreen) {
        [page closeAllMediaPresentationsWithCompletionHandler:^{ [page removeFromSuperview]; }];
    } else {
        [page removeFromSuperview];
    }
    [self.pages removeObjectForKey:page.pageID];
    // A spare takes no input: the monitor goes with the last page that does.
    BOOL inputs = NO;
    for (CFPageView *other in self.pages.allValues) inputs = inputs || !other.spare;
    if (!inputs && self.monitor) {
        [NSEvent removeMonitor:self.monitor];
        self.monitor = nil;
        self.tabAt = 0;
        [NSNotificationCenter.defaultCenter removeObserver:self.resigned];
        self.resigned = nil;
    }
}

// A page saves what it must not lose as it goes, so a trusted HTML page hears
// that it does (pageHost.js), out of sight, and the shell what it says then.
// One that does not answer in time is closed all the same.
- (void)leavePage:(CFPageView *)page {
    if (!page.source.previewID.length || page.mount) {
        [self closePage:page];
        return;
    }
    if (hasKeyboard(page)) [self.window makeFirstResponder:self.shell];
    page.hidden = YES;
    page.blocked = YES;
    page.entered = NO;
    page.lastInput = 0;
    void (^close)(void) = ^{ if (self.pages[page.pageID] == page) [self closePage:page]; };
    [page callAsyncJavaScript:@"return window.leave()" arguments:nil inFrame:nil inContentWorld:pluginWorld()
            completionHandler:^(id result, NSError *error) { close(); }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 500 * NSEC_PER_MSEC), dispatch_get_main_queue(), close);
}

// A capacity eviction can arrive just before the replacement surface
// finishes opening. Retire its mount now. Hold at most one detached view
// per window for the next mount only, with no bridge, input or subscriptions.
- (void)evictPage:(CFPageView *)page {
    // Limit the memory a process can accumulate across navigations.
    if (!page.hidden || !page.packageSession.length || self.capture || page.mount ||
        page.loading || page.recycled) return;
    self.handoff = page;
    [self closePage:page];
    NSString *key = page.pageID;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if ([self.handoff.pageID isEqual:key]) self.handoff = nil;
    });
}

- (CFPageView *)newViewForPacket:(NSDictionary *)packet {
    BOOL preview = [packet[@"previewID"] length] > 0;
    BOOL direct = preview || packet[@"srcDoc"] != nil;
    WKWebViewConfiguration *config = [[[WKWebViewConfiguration alloc] init] autorelease];
    CFDirectDocument *source = nil;
    CFPackageFiles *packageFiles = nil;
    if (direct) {
        config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
        source = [[[CFDirectDocument alloc] init] autorelease];
        if (preview) {
            source.previewID = packet[@"previewID"];
        } else {
            CFPackageFiles *handler = [[[CFPackageFiles alloc] init] autorelease];
            handler.files = packet[@"assets"];
            [config setURLSchemeHandler:handler forURLScheme:@"cf-sdk"];
            if (handler.files) [config setURLSchemeHandler:handler forURLScheme:@"cf-package"];
            [config setURLSchemeHandler:source forURLScheme:@"cf-document"];
            packageFiles = handler;
            // A plugin's page may open its dialogs' windows (mountPage: says which document may). The
            // window.open comes after the page has heard back from the shell, a moment after the
            // user's press, and is answered only for the dialog the shell expects.
            if (!self.capture) config.preferences.javaScriptCanOpenWindowsAutomatically = YES;
        }
        WKUserScript *bridge = [[[WKUserScript alloc] initWithSource:self.directScript
            injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES
            inContentWorld:pluginWorld()] autorelease];
        [config.userContentController addUserScript:bridge];
    } else {
        if (!self.pageStore) self.pageStore = [WKWebsiteDataStore nonPersistentDataStore];
        config.websiteDataStore = self.pageStore;
    }
    // A plugin's page only: its media player puts itself in full screen with the Fullscreen API,
    // which WebKit refuses a view unless it was made with this. Another document could cover the
    // screen with what looks like the app.
    BOOL fullscreen = direct && !preview && [packet[@"fullscreen"] boolValue];
    if (fullscreen) config.preferences.elementFullscreenEnabled = YES;
    CFPageView *page = [[CFPageView alloc] initWithFrame:NSZeroRect configuration:config];
    page.fullscreenable = fullscreen;
    page.source = source;
    page.packageFiles = packageFiles;
    page.direct = direct;
    if (direct && !preview && !self.capture) page.packageSession = packet[@"packageSession"];
    return page;
}

- (void)mountPage:(NSDictionary *)packet spare:(CFPageView *)spare {
    BOOL makesSpare = [packet[@"spare"] boolValue];
    if (!self.capture && !self.monitor && !makesSpare) [self watchInput];
    // A session refers to one immutable package in one daemon actor. An
    // update, restart, disable or reinstall always gives a different one.
    CFPageView *page = nil;
    BOOL reused = NO;
    if (spare) {
        // Its configuration is a package page's, and its files are this package's from now.
        page = spare;
        page.spare = NO;
        page.packageSession = packet[@"packageSession"];
        page.packageFiles.files = packet[@"assets"];
        reused = YES;
    } else if (packet[@"srcDoc"] && [self.handoff.packageSession isEqual:packet[@"packageSession"]] &&
               self.handoff.fullscreenable == [packet[@"fullscreen"] boolValue]) {
        page = [[self.handoff retain] autorelease];
        page.recycled = YES;
        reused = YES;
    }
    self.handoff = nil;
    if (!page) page = [[self newViewForPacket:packet] autorelease];
    page.spare = makesSpare && page.direct && !page.source.previewID && page.packageSession.length;
    BOOL direct = page.direct;
    [page.configuration.userContentController addScriptMessageHandler:self
        contentWorld:(direct ? pluginWorld() : WKContentWorld.pageWorld) name:@"pagePort"];
    page.lastInput = page.lastKey = 0;
    page.entered = NO;
    page.blocked = YES;
    page.exclusions = nil;
    page.pageID = packet[@"id"];
    page.mount = direct ? @{@"type":@"theme", @"scheme":packet[@"scheme"], @"background":packet[@"background"]} : packet;
    if (direct) {
        page.accessibilityLabel = packet[@"name"];
        [page paintCanvas:packet[@"background"]];
    }
    page.hidden = YES;
    page.navigationDelegate = self;
    // A plugin's page, not an artifact or a picture: its document may open its dialogs' windows. A
    // reused view is told again for each document, which its sandbox follows (CFDirectDocument).
    page.source.dialogs = direct && !page.source.previewID && !self.capture && [packet[@"dialogs"] boolValue];
    page.UIDelegate = page.source.dialogs ? self : nil;
    if (!page.dialogs) page.dialogs = [NSMutableArray array];
    if (!page.expected) page.expected = [NSMutableArray array];
    // A reused view's earlier document had its own dialogs: they went with it.
    for (CFDialogView *dialog in [[page.dialogs copy] autorelease]) [self closeDialog:dialog tell:NO];
    [page.expected removeAllObjects];
    self.pages[page.pageID] = page;
    if (page.fullscreenable) [page addObserver:self forKeyPath:@"fullscreenState" options:0 context:&fullscreenContext];
    [self.superview addSubview:page positioned:NSWindowBelow relativeTo:self.shell];
    if (self.capture && !cfIgnoreOcclusion(page)) {
        [self tellShell:page packet:@{@"type":@"failed"}];
        return;
    }
    if (page.source.previewID) {
        // Ordinary trusted documents keep their scoped preview origin for
        // relative resources. Only the initial request names the edition.
        NSURL *url = [NSURL URLWithString:packet[@"src"]];
        NSString *host = url.host;
        if (![url.scheme isEqual:@"http"] || !url.port || url.user || url.password ||
            !([host isEqual:@"127.0.0.1"] || [host isEqual:@"localhost"] || [host hasSuffix:@".localhost"])) {
            [self tellShell:page packet:@{@"type":@"failed"}];
            return;
        }
        page.source.documentURL = url.absoluteString;
        page.allowInitialLoad = YES;
        NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
        [request setValue:page.source.previewID forHTTPHeaderField:@"X-Code-Foundry-Document"];
        [page loadRequest:request];
    } else if (direct) {
        // A page that may open dialogs has an origin of its own, whose host is its document's id (128
        // random bits, from the shell), so that no two pages reach each other's windows or storage.
        NSString *host = @"plugin";
        NSString *docID = packet[@"id"];
        if (page.source.dialogs) {
            NSRegularExpression *hex = [NSRegularExpression regularExpressionWithPattern:@"^[0-9a-f]{32}$" options:0 error:nil];
            host = [docID isKindOfClass:NSString.class] && [hex numberOfMatchesInString:docID options:0 range:NSMakeRange(0, docID.length)] == 1
                ? docID : [[NSUUID.UUID.UUIDString stringByReplacingOccurrencesOfString:@"-" withString:@""] lowercaseString];
        }
        page.source.documentURL = [NSString stringWithFormat:@"cf-document://%@/%@/index.html", host, NSUUID.UUID.UUIDString];
        page.source.html = packet[@"srcDoc"];
        page.allowInitialLoad = YES;
        if (!reused) {
            [page loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:page.source.documentURL]]];
        } else {
            // Do not show pixels from the previous document during navigation.
            page.unready = YES;
            page.alphaValue = 0;
            // Replace the outgoing history item. An old document that no
            // longer services JS must not prevent the new tab from loading.
            [page callAsyncJavaScript:@"location.replace(url)" arguments:@{@"url":page.source.documentURL}
                              inFrame:nil inContentWorld:pluginWorld() completionHandler:nil];
            NSString *key = page.pageID;
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
                CFPageView *pending = self.pages[key];
                if (!pending.allowInitialLoad) return;
                [pending loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:pending.source.documentURL]]];
            });
        }
    } else {
        [page loadHTMLString:self.document baseURL:nil];
    }
}

// The shell hears when a page goes into WebKit's full-screen window and when it is back, for the
// app's chords that wait for that (NativePage's windowed). A page back takes the layout that came
// meanwhile.
- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    if (context != &fullscreenContext) {
        [super observeValueForKeyPath:keyPath ofObject:object change:change context:context];
        return;
    }
    CFPageView *page = object;
    if (self.pages[page.pageID] != page) return;
    if (page.fullscreenState == WKFullscreenStateNotInFullscreen) {
        page.fullscreenExits++;
        page.leaving = NO;
        // WebKit's own exit has put the view back by now; its quick close may not have (rehome:).
        [self rehome:page];
    }
    [self tellShell:page packet:cfFullscreenPacket(page.fullscreenState)];
    if (page.fullscreenState != WKFullscreenStateNotInFullscreen || !page.laidOut) return;
    NSDictionary *packet = [[page.laidOut retain] autorelease];
    page.laidOut = nil;
    [self layoutPage:page packet:packet];
}

// The page leaves full screen as Escape takes it out (pagefullscreen.js): WebKit's exit and AppKit's
// animation, at the end of which WebKit has put the view back here, and only then says that it is
// out (observeValueForKeyPath:).
- (void)endFullscreen:(CFPageView *)page {
    if (page.leaving) return;
    page.leaving = YES;
    cfExitFullscreen(page, self.fullscreenExit, nil);
    [self closeFullscreen:page after:page.fullscreenExits waits:2];
}

// A page whose script does not answer (a long loop, an alert of its own) runs no exit, and what the
// app shows would wait behind the video. After a second, two once WebKit is on its way out, WebKit's
// window is closed at once. Only then, as that leaves the view in no window until
// observeValueForKeyPath: puts it back.
- (void)closeFullscreen:(CFPageView *)page after:(NSUInteger)exits waits:(int)waits {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (self.pages[page.pageID] != page || page.fullscreenExits != exits ||
            page.fullscreenState == WKFullscreenStateNotInFullscreen) return;
        if (page.fullscreenState == WKFullscreenStateExitingFullscreen && waits > 1) {
            [self closeFullscreen:page after:exits waits:waits - 1];
            return;
        }
        page.leaving = NO;
        page.lost = ^{ [self rehome:page]; };
        [page closeAllMediaPresentationsWithCompletionHandler:nil];
    });
}

// WebKit's quick close (closeFullscreen:, a web process that has ended) lets its window go with the
// view in it, and says that the page is out only once the page's process answers. The view comes
// back where the app placed it last, as WebKit's own exit puts it back, with what the app laid out
// meanwhile.
- (void)rehome:(CFPageView *)page {
    page.lost = nil;
    if (self.pages[page.pageID] != page || page.superview == self.superview) return;
    [self.superview addSubview:page positioned:NSWindowBelow relativeTo:self.shell];
    page.autoresizingMask = NSViewNotSizable;
    page.frame = page.placed;
    NSDictionary *packet = [[page.laidOut retain] autorelease];
    page.laidOut = nil;
    if (packet) [self placePage:page packet:packet];
}

- (void)layoutPage:(CFPageView *)page packet:(NSDictionary *)packet {
    // In WebKit's full-screen window its place here is a stand-in until it comes back, laid out
    // anew then (observeValueForKeyPath:). What hides it, or puts something of the app's over it,
    // ends full screen, so that the user sees that. Back here before WebKit says so (rehome:), it
    // is laid out as any page.
    if (page.fullscreenState != WKFullscreenStateNotInFullscreen && page.superview != self.superview) {
        page.laidOut = packet;
        if (NSIsEmptyRect(boundsOf(packet, 1)) || [packet[@"blocked"] boolValue]) [self endFullscreen:page];
        return;
    }
    [self placePage:page packet:packet];
}

- (void)placePage:(CFPageView *)page packet:(NSDictionary *)packet {
    CGFloat zoom = self.shell.pageZoom;
    NSRect box = boundsOf(packet, zoom);
    if (!self.shell.isFlipped) box.origin.y = NSHeight(self.shell.bounds) - NSMaxY(box);
    // Preserve the last viewport while parked. Resizing a virtual list
    // to zero can discard its measurements and change the scroll offset.
    if (!NSIsEmptyRect(box)) {
        page.frame = [self.shell convertRect:box toView:self.superview];
        page.placed = page.frame;
        if (page.pageZoom != zoom) page.pageZoom = zoom;
    }
    BOOL wasBlocked = page.blocked || page.hidden;
    // The shell takes the keyboard before the page is hidden, as closePage does. Hidden with the
    // keyboard, the page would give it to the window itself (AppKit finds no next key view for it),
    // and then nothing has it: no key arrives anywhere. A page without it gives nobody anything.
    if ((NSIsEmptyRect(box) || [packet[@"blocked"] boolValue]) && hasKeyboard(page)) [self.window makeFirstResponder:self.shell];
    page.hidden = NSIsEmptyRect(box);
    page.blocked = [packet[@"blocked"] boolValue];
    page.held = [packet[@"held"] boolValue];
    page.alphaValue = page.held || page.unready ? 0 : 1;
    if (wasBlocked != (page.blocked || page.hidden)) {
        page.accessibilityHidden = page.blocked || page.hidden;
        NSAccessibilityPostNotification(page, NSAccessibilityLayoutChangedNotification);
    }
    page.exclusions = packet[@"exclude"];
    if (page.hidden || page.blocked) [page cancelCredential];
    // Its dialog's input is the page's, also while its own frame is blocked or behind another tab.
    if ((page.hidden || page.blocked) && !dialogKeyboard(page)) {
        page.lastInput = 0;
        page.entered = NO;
    }
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    // Only the shell can configure a pane. The direct handler exists only
    // in the isolated host world. Preflight every page message there.
    if (!message.frameInfo.isMainFrame || ![message.body isKindOfClass:NSDictionary.class]) return;
    NSDictionary *packet = message.body;
    NSString *type = packet[@"type"];
    if (message.webView == self.shell) {
        NSString *key = packet[@"id"];
        if (![key isKindOfClass:NSString.class] || key.length == 0) return;
        CFPageView *page = self.pages[key];
        if ([type isEqual:@"mount"]) {
            // The spare goes to the page's own document, as a view that another tab of the package left does.
            // A view is made able to take the screen or not (newViewForPacket:): it goes only to a page that may.
            CFPageView *spare = [packet[@"take"] boolValue] && page.spare && packet[@"srcDoc"] &&
                [packet[@"packageSession"] length] && !self.capture &&
                page.fullscreenable == [packet[@"fullscreen"] boolValue] ? [[page retain] autorelease] : nil;
            [self closePage:page];
            if (!self.capture || packet[@"srcDoc"]) [self mountPage:packet spare:spare];
        } else if (page) {
            if ([type isEqual:@"close"]) [self leavePage:page];
            else if ([type isEqual:@"evict"]) [self evictPage:page];
            else if ([type isEqual:@"layout"]) [self layoutPage:page packet:packet];
            // What the shell says of the page's dialogs (components/plugin/PageDialogs.tsx).
            else if ([type isEqual:@"dialog-expect"]) [self expectDialog:page key:packet[@"key"]];
            else if ([type isEqual:@"dialog-layout"]) [self layoutDialog:page packet:packet];
            else if ([type isEqual:@"dialog-close"]) {
                for (CFDialogView *dialog in [[page.dialogs copy] autorelease]) {
                    if ([dialog.key isEqual:packet[@"key"]]) [self closeDialog:dialog tell:NO];
                }
            }
            // The tab's name, for a document that was loaded before its tab or kept from another.
            else if ([type isEqual:@"label"] && page.direct && [packet[@"name"] isKindOfClass:NSString.class]) page.accessibilityLabel = packet[@"name"];
            // The app is to show something: the page leaves full screen (endFullscreen:), and the shell
            // hears it back once it is out (observeValueForKeyPath:).
            else if ([type isEqual:@"windowed"]) {
                if (page.fullscreenState == WKFullscreenStateNotInFullscreen) [self tellShell:page packet:cfFullscreenPacket(page.fullscreenState)];
                else [self endFullscreen:page];
            }
            else if ([type isEqual:@"shell"] && hasKeyboard(page)) {
                page.entered = NO;
                page.lastInput = 0;
                [self.window makeFirstResponder:self.shell];
            }
            // The find bar over the page closes: the keyboard goes back to where it was in the
            // page. It is no input of the user's in the page, so it is good for no action.
            else if ([type isEqual:@"return"] && !self.capture && !page.blocked && !page.hidden && hasKeyboard(self.shell)) {
                for (CFPageView *other in self.pages.allValues) other.entered = other == page;
                page.lastInput = 0;
                [self.window makeFirstResponder:page];
            }
            else if ([type isEqual:@"focus"] && !self.capture && !page.blocked && !page.hidden) {
                if (!self.tabAt || NSProcessInfo.processInfo.systemUptime - self.tabAt > 0.25) return;
                self.tabAt = 0;
                page.entered = YES;
                [self.window makeFirstResponder:page];
                [self tellShell:page packet:@{@"type":@"enter"}];
                deliver(page, page.direct ? @{@"type":@"focus", @"backwards":@(self.tabBackwards)} : packet);
            } else if ([type isEqual:@"post"] || [type isEqual:@"theme"]) deliver(page, packet);
        }
        return;
    }
    if (![message.webView isKindOfClass:CFPageView.class]) return;
    CFPageView *page = (CFPageView *)message.webView;
    if (self.pages[page.pageID] != page) return;
    if (page.direct && (![message.world isEqual:pluginWorld()] ||
        ![page.source.documentURL isEqual:packet[@"documentURL"]])) return;
    // Only the window says that cmd is held (hold:); a page in the page's world could post it.
    if ([type isEqual:@"hold"]) return;
    if ([type isEqual:@"leave"]) {
        if (!hasKeyboard(page) || page.blocked || page.hidden) return;
        page.entered = NO;
        page.lastInput = 0;
        [self.window makeFirstResponder:self.shell];
    } else if ([type isEqual:@"ready"] && page.mount) {
        page.unready = NO;
        page.alphaValue = page.held ? 0 : 1;
        deliver(page, page.mount);
        page.mount = nil;
    }
    [self tellShell:page packet:packet];
}

// A page's dialogs ---------------------------------------------------------------------------------

// The most a page may have open or expected at once: a dialog, one opened from it, and one more.
static const NSUInteger maxDialogs = 3;
// How long the window waits for the window.open that the shell said would come.
static const NSTimeInterval expectSeconds = 5;

// A page may open a dialog only while it is on screen in the window in front, or from its dialog
// that has the keyboard: a tab that went behind it while it was open does not take that away.
static BOOL mayOpenDialog(CFPageView *page) {
    return page.source.dialogs && page.window.isKeyWindow && (!page.hidden || dialogKeyboard(page));
}

// The page's dialog on top at point (in the router's superview), if one is on screen there.
- (CFDialogView *)dialogAt:(NSPoint)point {
    CFDialogView *found = nil;
    for (CFPageView *page in self.pages.allValues) {
        for (CFDialogView *dialog in page.dialogs) {
            if (dialog.onTop && NSPointInRect(point, dialog.frame) && ![dialog holeAt:point]) found = dialog;
        }
    }
    return found;
}

// The dialog that is on screen and on top, if a page has one.
- (CFDialogView *)topDialog {
    for (CFPageView *page in self.pages.allValues) {
        for (CFDialogView *dialog in page.dialogs) {
            if (dialog.onTop) return dialog;
        }
    }
    return nil;
}

- (void)expectDialog:(CFPageView *)page key:(NSString *)key {
    if (self.capture || !mayOpenDialog(page) || ![key isKindOfClass:NSString.class] || key.length == 0 || key.length > 64) return;
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    [page.expected filterUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(NSArray *entry, NSDictionary *bindings) {
        return [entry[1] doubleValue] > now;
    }]];
    if (page.expected.count + page.dialogs.count >= maxDialogs) return;
    [page.expected addObject:@[key, @(now + expectSeconds)]];
}

// Only the dialog that the shell expects gets a window: about:blank, opened by the page's own main
// frame while it is on screen in the window in front, at most maxDialogs. Every other window.open of
// the page answers null, and so does one of a dialog's document (it is no CFPageView).
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
   forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    if (![webView isKindOfClass:CFPageView.class]) return nil;
    CFPageView *page = (CFPageView *)webView;
    NSString *url = action.request.URL.absoluteString ?: @"";
    if (self.pages[page.pageID] != page || self.capture || !mayOpenDialog(page) || !action.sourceFrame.isMainFrame ||
        (url.length && ![url isEqual:@"about:blank"]) || page.dialogs.count >= maxDialogs) return nil;
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    NSString *key = nil;
    while (page.expected.count && !key) {
        NSArray *entry = [[page.expected.firstObject retain] autorelease];
        [page.expected removeObjectAtIndex:0];
        if ([entry[1] doubleValue] > now) key = entry[0];
    }
    if (!key) return nil;
    CFDialogView *dialog = [[[CFDialogView alloc] initWithFrame:NSZeroRect configuration:configuration] autorelease];
    dialog.key = key;
    dialog.owner = page;
    dialog.UIDelegate = self;
    dialog.navigationDelegate = self;
    dialog.hidden = YES;
    dialog.alphaValue = 0;
    dialog.accessibilityLabel = page.accessibilityLabel;
    dialog.appearance = page.appearance;
    @try {
        // Transparent: it lies over the whole app, which shows through its document's backdrop.
        [dialog setValue:@NO forKey:@"drawsBackground"];
    } @catch (NSException *exception) {
    }
    // Over the shell, and over the dialogs before it.
    NSView *below = self;
    for (CFPageView *other in self.pages.allValues) {
        for (CFDialogView *open in other.dialogs) {
            if ([self.superview.subviews indexOfObject:open] > [self.superview.subviews indexOfObject:below]) below = open;
        }
    }
    [self.superview addSubview:dialog positioned:NSWindowAbove relativeTo:below];
    [page.dialogs addObject:dialog];
    [self tellShell:page packet:@{@"type":@"dialog-opened", @"key":key}];
    return dialog;
}

// WebKit gives the keyboard away when Tab runs past a document's last control (WKUIDelegatePrivate; 0
// is backward). A dialog keeps it, and its document comes round to its other end (pagelib/dialog.tsx,
// cf:dialog-wrap); a page goes on to the next view, as WebKit does for a view whose delegate does not
// answer this.
- (void)_webView:(WKWebView *)webView takeFocus:(NSInteger)direction {
    NSWindow *window = webView.window;
    if (![webView isKindOfClass:CFDialogView.class]) {
        if (direction == 0) [window selectKeyViewPrecedingView:webView];
        else [window selectKeyViewFollowingView:webView];
        return;
    }
    if (window.firstResponder == webView) [window makeFirstResponder:window];
    [window makeFirstResponder:webView];
    // Which controls Tab reaches at the other end is the Mac's Keyboard navigation, read where WebKit
    // reads it: on, every control; off, text fields and lists only.
    BOOL navigation = ([NSUserDefaults.standardUserDefaults integerForKey:@"AppleKeyboardUIMode"] & 2) != 0;
    NSString *wrap = [NSString stringWithFormat:@"document.dispatchEvent(new CustomEvent('cf:dialog-wrap', "
        "{ detail: { backward: %@, keyboardNavigation: %@ } })), 0",
        direction == 0 ? @"true" : @"false", navigation ? @"true" : @"false"];
    [webView evaluateJavaScript:wrap completionHandler:nil];
}

// The page closed its dialog's window itself (window.close()).
- (void)webViewDidClose:(WKWebView *)webView {
    if ([webView isKindOfClass:CFDialogView.class]) [self closeDialog:(CFDialogView *)webView tell:YES];
}

- (void)closeDialog:(CFDialogView *)dialog tell:(BOOL)tell {
    CFPageView *page = dialog.owner;
    if (![page.dialogs containsObject:dialog]) return;
    [[dialog retain] autorelease];
    BOOL keys = hasKeyboard(dialog);
    [page.dialogs removeObject:dialog];
    dialog.onTop = NO;
    dialog.UIDelegate = nil;
    dialog.navigationDelegate = nil;
    [dialog stopLoading];
    [dialog removeFromSuperview];
    if (keys) {
        // The keyboard goes back where it came from: to the dialog under it, which the shell lays out
        // on top next; else to the page, the user's place while it is on screen, though the frame the
        // shell is taking down still blocks it. A page behind another tab gives it to the shell, which
        // gives it to what is on screen now.
        if (page.dialogs.count || self.pages[page.pageID] != page || page.hidden) [self.window makeFirstResponder:self.shell];
        else {
            for (CFPageView *other in self.pages.allValues) other.entered = other == page;
            page.handing = YES;
            [self.window makeFirstResponder:page];
            page.handing = NO;
        }
    }
    if (tell && self.pages[page.pageID] == page) [self tellShell:page packet:@{@"type":@"dialog-closed", @"key":dialog.key}];
}

// The shell lays the dialog's view over the whole app: its document draws the backdrop, the frame and
// the content (pagelib/dialog.tsx). shown: the document is drawn at this size. top: none of the app's
// dialogs is over it. Until both, the view is out of sight and takes no press, so that all of it comes
// on screen in one frame, and the app's dialog over it is seen and pressed; its document keeps what is
// typed in it. As it comes on top it has the keyboard, where its document had it.
- (void)layoutDialog:(CFPageView *)page packet:(NSDictionary *)packet {
    CFDialogView *dialog = nil;
    for (CFDialogView *open in page.dialogs) {
        if ([open.key isEqual:packet[@"key"]]) dialog = open;
    }
    if (!dialog) return;
    CGFloat zoom = self.shell.pageZoom;
    NSRect box = boundsOf(packet, zoom);
    if (!self.shell.isFlipped) box.origin.y = NSHeight(self.shell.bounds) - NSMaxY(box);
    // Its page may be behind another tab meanwhile: the dialog stays, and the switch is behind it.
    BOOL seen = [packet[@"shown"] boolValue] && [packet[@"top"] boolValue] && !NSIsEmptyRect(box);
    if (!NSIsEmptyRect(box)) {
        dialog.frame = [self.shell convertRect:box toView:self.superview];
        if (dialog.pageZoom != zoom) dialog.pageZoom = zoom;
    }
    // What the app draws over it (components/plugin/PageDialogs.tsx): as a page's exclusions, in the
    // shell's CSS pixels.
    NSMutableArray<NSDictionary *> *holes = [NSMutableArray array];
    NSArray *exclude = [packet[@"exclude"] isKindOfClass:NSArray.class] ? packet[@"exclude"] : @[];
    for (NSDictionary *at in exclude) {
        if (![at isKindOfClass:NSDictionary.class]) continue;
        NSRect hole = boundsOf(at, zoom);
        if (NSIsEmptyRect(hole)) continue;
        if (!self.shell.isFlipped) hole.origin.y = NSHeight(self.shell.bounds) - NSMaxY(hole);
        NSNumber *radius = [at[@"r"] isKindOfClass:NSNumber.class] ? at[@"r"] : @0;
        [holes addObject:@{
            @"rect" : [NSValue valueWithRect:[self.shell convertRect:hole toView:dialog]],
            @"radius" : @(radius.doubleValue * zoom),
        }];
    }
    dialog.holes = holes;
    // Drawing, but out of sight: a hidden view would not draw its document at its size.
    dialog.hidden = NSIsEmptyRect(box);
    dialog.alphaValue = seen ? 1 : 0;
    if (!seen) {
        dialog.onTop = NO;
        if (hasKeyboard(dialog)) [self.window makeFirstResponder:self.shell];
    } else if (!dialog.onTop) {
        dialog.onTop = YES;
        for (CFPageView *other in self.pages.allValues) other.entered = other == page;
        [self.window makeFirstResponder:dialog];
    }
}

// -------------------------------------------------------------------------------------------------

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    // A dialog's document is the about:blank the page writes into.
    if ([webView isKindOfClass:CFDialogView.class]) {
        BOOL blank = action.targetFrame.mainFrame && [action.request.URL.absoluteString isEqual:@"about:blank"];
        decide(blank ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
        return;
    }
    CFPageView *page = (CFPageView *)webView;
    NSString *url = action.request.URL.absoluteString;
    if (page.direct) {
        BOOL initial = page.allowInitialLoad && action.targetFrame.mainFrame && [url isEqual:page.source.documentURL];
        if (initial) page.allowInitialLoad = NO;
        if (!initial && page.source.previewID && action.targetFrame) {
            if (!action.targetFrame.mainFrame) {
                decide(WKNavigationActionPolicyAllow);
                return;
            }
            // A different main document never inherits this view's host.
            // The shell can open a local link in a fresh sandbox instead.
            if (!page.mount && action.sourceFrame.mainFrame && [action.request.HTTPMethod isEqual:@"GET"] && url) {
                [self tellShell:page packet:@{@"type":@"navigate", @"url":url}];
            }
        }
        decide(initial ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
        return;
    }
    BOOL allowed = action.targetFrame && (!action.targetFrame.mainFrame ||
        (page.mount != nil && [url isEqual:@"about:blank"]));
    decide(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

// A missing or stale grant, an older daemon, a redirect or ordinary
// preview bytes must never execute as the verified top-level document.
- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)response
        decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
    if (![webView isKindOfClass:CFPageView.class]) {
        decide(WKNavigationResponsePolicyAllow);
        return;
    }
    CFPageView *page = (CFPageView *)webView;
    if (page.source.previewID && response.isForMainFrame) {
        NSHTTPURLResponse *http = [response.response isKindOfClass:NSHTTPURLResponse.class] ? (NSHTTPURLResponse *)response.response : nil;
        if (http.statusCode != 200 || ![http.URL.absoluteString isEqual:page.source.documentURL] ||
            ![http.MIMEType isEqual:@"text/html"] ||
            ![[http valueForHTTPHeaderField:@"X-Code-Foundry-Document"] isEqual:page.source.previewID]) {
            decide(WKNavigationResponsePolicyCancel);
            [self tellShell:page packet:@{@"type":@"failed"}];
            return;
        }
    }
    decide(WKNavigationResponsePolicyAllow);
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view {
    // A dialog shares its page's process, and goes with it.
    if ([view isKindOfClass:CFDialogView.class]) {
        [self closeDialog:(CFDialogView *)view tell:YES];
        return;
    }
    for (CFDialogView *dialog in [[((CFPageView *)view).dialogs copy] autorelease]) [self closeDialog:dialog tell:YES];
    ((CFPageView *)view).spare = NO;
    [self tellShell:(CFPageView *)view packet:@{@"type":@"failed", @"reason":@"The page's process ended"}];
}
@end

// A document is a sibling below the shell, so it can come first in subviews.
WKWebView *cfShotWebView(NSView *view) {
    if ([view isKindOfClass:CFPageView.class]) return nil;
    if ([view isKindOfClass:WKWebView.class]) return (WKWebView *)view;
    for (NSView *child in view.subviews) {
        WKWebView *shell = cfShotWebView(child);
        if (shell) return shell;
    }
    return nil;
}

static CFPageRouter *routerFor(NSWindow *win) {
    for (NSView *child in win.contentView.subviews) {
        if ([child isKindOfClass:CFPageRouter.class]) return (CFPageRouter *)child;
    }
    return nil;
}

// Where the keyboard goes when a blocked page refused it: its dialog on top, else the shell.
static NSView *cfKeyboardBack(NSWindow *win) {
    CFPageRouter *router = routerFor(win);
    return [router topDialog] ?: router.shell;
}

static void tellMissing(WKWebView *view, NSString *url) {
    [routerFor(view.window) tellShell:(CFPageView *)view packet:@{@"type":@"missing", @"url":url}];
}

extern void cfCredentialResult(uintptr_t token, const char *value, int size);

// Keychain entry stays in AppKit. The document selects a key, never the
// owner, wording, default value, destination or whether to show the sheet.
void cfEditCredential(uintptr_t token, const char *pageID, const char *plugin, const char *key, const char *warning,
                      bool replace, bool backend, bool service, int maxBytes) {
    @autoreleasepool {
        NSString *identifier = [NSString stringWithUTF8String:pageID];
        NSString *owner = [NSString stringWithUTF8String:plugin];
        NSString *account = [NSString stringWithUTF8String:key];
        NSString *notice = [NSString stringWithUTF8String:warning];
        dispatch_async(dispatch_get_main_queue(), ^{
            NSWindow *window = NSApp.keyWindow;
            CFPageRouter *router = routerFor(window);
            CFPageView *page = router.pages[identifier];
            if (!page.direct || router.capture || page.hidden || page.blocked || !page.entered ||
                window.attachedSheet || page.credentialSheet || !hasKeyboard(page)) {
                cfCredentialResult(token, NULL, 0);
                return;
            }
            NSAlert *alert = [[[NSAlert alloc] init] autorelease];
            alert.messageText = [NSString stringWithFormat:@"%@ credential for %@?",
                replace ? @"Replace" : @"Save", owner];
            NSString *access = backend ? @"The plugin’s backend can read this value." :
                @"The page can check whether it’s saved. It can’t read the value.";
            if (notice.length) access = [access stringByAppendingFormat:@"\n\n%@", notice];
            alert.informativeText = [NSString stringWithFormat:@"Code Foundry will %@ “%@” in your login Keychain. %@",
                replace ? @"replace" : @"save", account, access];
            NSSecureTextField *field = [[[NSSecureTextField alloc] initWithFrame:NSMakeRect(0, 0, 300, 26)] autorelease];
            field.placeholderString = service ? @"Bearer token" : (replace ? @"New credential" : @"Credential");
            [field setAccessibilityLabel:field.placeholderString];
            alert.accessoryView = field;
            NSString *saveTitle = service ? (replace ? @"Replace and allow" : @"Save and allow") : (replace ? @"Replace" : @"Save to Keychain");
            NSButton *save = [alert addButtonWithTitle:saveTitle];
            [alert addButtonWithTitle:@"Cancel"];
            save.enabled = NO;
            id observer = [NSNotificationCenter.defaultCenter addObserverForName:NSControlTextDidChangeNotification
                object:field queue:nil usingBlock:^(NSNotification *note) {
                    NSUInteger length = [field.stringValue lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
                    save.enabled = length > 0 && length <= maxBytes;
                    save.title = length > maxBytes ? @"Too long" : saveTitle;
                }];
            alert.window.appearance = [NSAppearance appearanceNamed:page.darkScheme ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
            alert.window.initialFirstResponder = field;
            page.credentialToken = token;
            page.credentialSheet = alert.window;
            [alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse response) {
                [NSNotificationCenter.defaultCenter removeObserver:observer];
                BOOL current = page.credentialToken == token && router.pages[identifier] == page &&
                    !page.hidden && !page.blocked && response == NSAlertFirstButtonReturn;
                page.credentialToken = 0;
                page.credentialSheet = nil;
                NSString *value = current ? field.stringValue : nil;
                NSUInteger length = [value lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
                cfCredentialResult(token, value.UTF8String, length <= maxBytes ? (int)length : 0);
                field.stringValue = @"";
            }];
        });
    }
}

void cfCancelCredential(uintptr_t token) {
    dispatch_async(dispatch_get_main_queue(), ^{
        for (NSWindow *window in NSApp.windows) {
            for (CFPageView *page in routerFor(window).pages.allValues) {
                if (page.credentialToken == token) [page cancelCredential];
            }
        }
    });
}

// The process owns a single source. Resolve windows at delivery time so
// the handler never keeps a window, a shell or a plugin document alive.
static void releaseParkedPages(void) {
    for (NSWindow *window in NSApp.windows) {
        CFPageRouter *router = routerFor(window);
        router.handoff = nil;
        if (router.capture || !router.pages.count) continue;
        [router.shell evaluateJavaScript:@"window.dispatchEvent(new Event('cf-page-pressure'))" completionHandler:nil];
    }
}

static void watchPageMemory(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        static dispatch_source_t pressure;
        pressure = dispatch_source_create(DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
            DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL, dispatch_get_main_queue());
        if (!pressure) return;
        dispatch_source_set_event_handler(pressure, ^{ releaseParkedPages(); });
        dispatch_resume(pressure);
    });
}

// A document ID belongs to one NativePage mount. Never substitute a new
// document or a page from an interactive window for a vanished one.
WKWebView *cfShotDocument(NSWindow *win, NSString *identifier) {
    CFPageRouter *router = routerFor(win);
    CFPageView *page = router.pages[identifier];
    return router.capture && page.direct && !page.hidden && !page.blocked ? page : nil;
}

// A snapshot leaves out the color behind the document.
CGColorRef cfShotCanvas(WKWebView *page) {
    return ((CFPageView *)page).canvas.CGColor;
}

void cfClearShotPages(void *window) {
    CFPageRouter *router = routerFor((__bridge NSWindow *)window);
    if (!router.capture) return;
    for (CFPageView *page in router.pages.allValues) [router closePage:page];
}

int cfInstallPages(void *window, const char *document, const char *direct, const char *fullscreenExit, bool capture) {
    NSWindow *win = (__bridge NSWindow *)window;
    CFPageRouter *installed = routerFor(win);
    if (installed) return installed.capture == capture;
    for (NSView *child in win.contentView.subviews) {
        if (![child isKindOfClass:WKWebView.class]) continue;
        WKWebView *shell = (WKWebView *)child;
        @try {
            // Shots composite the two bitmaps, so the shell can be opaque.
            if (!capture && [[shell valueForKey:@"drawsBackground"] boolValue]) return 0;
        } @catch (NSException *exception) {
            return 0;
        }
        CFPageRouter *router = [[[CFPageRouter alloc] initWithFrame:win.contentView.bounds] autorelease];
        router.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        router.shell = shell;
        router.capture = capture;
        if (!capture) watchPageMemory();
        router.pages = [NSMutableDictionary dictionary];
        router.document = [NSString stringWithUTF8String:document];
        router.directScript = [NSString stringWithUTF8String:direct];
        router.fullscreenExit = [NSString stringWithUTF8String:fullscreenExit];
        [win.contentView addSubview:router positioned:NSWindowAbove relativeTo:shell];
        [shell.configuration.userContentController addScriptMessageHandler:router name:@"pageViews"];
        [shell evaluateJavaScript:@"window.dispatchEvent(new Event('cf-page-available'))" completionHandler:nil];
        return 1;
    }
    return 0;
}
