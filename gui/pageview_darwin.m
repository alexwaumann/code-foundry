#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>

// Both views of the offscreen window need animation frames for a shot.
BOOL cfIgnoreOcclusion(WKWebView *view) {
    SEL occlusion = NSSelectorFromString(@"_setWindowOcclusionDetectionEnabled:");
    if (![view respondsToSelector:occlusion]) return NO;
    ((void (*)(id, SEL, BOOL))objc_msgSend)(view, occlusion, NO);
    return YES;
}

extern void *cfPluginAsset(const char *path, size_t *size);

// One handler per page. A URL looks up an immutable asset in this package,
// never a path on disk. No handler is installed in Wails or file viewers.
@interface CFPackageFiles : NSObject <WKURLSchemeHandler>
@property(copy) NSDictionary *files;
@end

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
        mime = [path hasSuffix:@".css"] ? @"text/css" : @"text/javascript";
    } else if ([url.scheme isEqual:@"cf-package"] && [url.host isEqual:@"bundle"] && [path hasPrefix:@"/ui/"]) {
        NSDictionary *asset = self.files[[path substringFromIndex:1]];
        if (asset) bytes = [[[NSData alloc] initWithBase64EncodedString:asset[@"data"] options:0] autorelease];
        mime = asset[@"mime"];
    }
    if (!bytes) {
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
// immediately BELOW it. Its only top document is pageframe.html. Do not give
// it Wails' scheme, handlers, preferences or website data store.
@interface CFPageView : WKWebView
@property(copy) NSString *pageID;
@property(retain) NSDictionary *mount;
@property(retain) NSArray *exclusions;
@property BOOL blocked;
@property BOOL entered;
@property BOOL documentOnly;
@property NSTimeInterval lastInput;
@end

@implementation CFPageView
- (void)dealloc {
    [_pageID release];
    [_mount release];
    [_exclusions release];
    [super dealloc];
}
@end

// A non-drawing view above the shell. Hit testing happens entirely in AppKit:
// a slow page can't hold the main thread up waiting for a script reply.
@interface CFPageRouter : NSView <WKScriptMessageHandler, WKNavigationDelegate>
@property(assign) WKWebView *shell;
@property BOOL capture;
@property(copy) NSString *document;
@property(retain) NSMutableDictionary<NSString *, CFPageView *> *pages;
@property(retain) id monitor;
@property(retain) WKWebsiteDataStore *pageStore;
@property NSTimeInterval tabAt;
@end

static BOOL hasKeyboard(NSView *view) {
    NSResponder *first = view.window.firstResponder;
    return [first isKindOfClass:[NSView class]] && [(NSView *)first isDescendantOf:view];
}

static NSRect boundsOf(NSDictionary *box, CGFloat zoom) {
    return NSMakeRect([box[@"x"] doubleValue] * zoom, [box[@"y"] doubleValue] * zoom,
                      [box[@"w"] doubleValue] * zoom, [box[@"h"] doubleValue] * zoom);
}

// Values travel as structured arguments, never concatenated JavaScript.
static void deliver(WKWebView *view, NSDictionary *packet) {
    [view callAsyncJavaScript:@"window.deliver(packet)" arguments:@{@"packet": packet}
                      inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}

@implementation CFPageRouter
- (void)dealloc {
    if (_monitor) [NSEvent removeMonitor:_monitor];
    [_monitor release];
    [_pageStore release];
    [_pages release];
    [_document release];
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
    BOOL present = !self.capture && page.entered && !page.hidden && !page.blocked &&
                   page.window.keyWindow && hasKeyboard(page);
    // At most one command or event per recent AppKit gesture in a plugin.
    // State messages (including ready) never consume the gesture.
    if (page.documentOnly && [packet[@"input"] boolValue]) {
        present = present && page.lastInput > 0 && NSProcessInfo.processInfo.systemUptime - page.lastInput < 2;
        page.lastInput = 0;
    }
    [self.shell callAsyncJavaScript:@"window.dispatchEvent(new CustomEvent('cf-page-view',{detail:{id,packet,present}}))"
                          arguments:@{@"id":page.pageID, @"packet":packet, @"present":@(present)}
                            inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}

- (void)watchInput {
    // User presence for bridge operations comes from real input. Taking
    // focus from script alone must not grant a page permission to act.
    __block CFPageRouter *router = self;
    self.monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown|NSEventMaskRightMouseDown|NSEventMaskOtherMouseDown|NSEventMaskKeyDown
        handler:^NSEvent *(NSEvent *event) {
            if (event.window != router.window) return event;
            if (event.type == NSEventTypeKeyDown) {
                for (CFPageView *page in router.pages.allValues) {
                    if (page.documentOnly && hasKeyboard(page)) page.lastInput = event.timestamp;
                }
                router.tabAt = event.keyCode == 48 && hasKeyboard(router.shell) ? event.timestamp : 0;
                return event;
            }
            router.tabAt = 0;
            CFPageView *hit = [router pageAt:[router.superview convertPoint:event.locationInWindow fromView:nil]];
            for (CFPageView *page in router.pages.allValues) page.entered = page == hit;
            if (hit.documentOnly) hit.lastInput = event.timestamp;
            if (hit) [router tellShell:hit packet:@{@"type":@"enter"}];
            return event;
        }];
}

- (void)closePage:(CFPageView *)page {
    if (!page) return;
    if (hasKeyboard(page)) [self.window makeFirstResponder:self.shell];
    page.navigationDelegate = nil;
    [page.configuration.userContentController removeScriptMessageHandlerForName:@"pagePort"];
    [page stopLoading];
    [page removeFromSuperview];
    [self.pages removeObjectForKey:page.pageID];
    if (!self.pages.count && self.monitor) {
        [NSEvent removeMonitor:self.monitor];
        self.monitor = nil;
        self.tabAt = 0;
    }
}

- (void)mountPage:(NSDictionary *)packet {
    WKWebViewConfiguration *config = [[[WKWebViewConfiguration alloc] init] autorelease];
    if (!self.capture && !self.monitor) [self watchInput];
    if (!self.pageStore) self.pageStore = [WKWebsiteDataStore nonPersistentDataStore];
    config.websiteDataStore = self.pageStore;
    if (packet[@"srcDoc"]) {
        CFPackageFiles *handler = [[[CFPackageFiles alloc] init] autorelease];
        handler.files = packet[@"assets"];
        [config setURLSchemeHandler:handler forURLScheme:@"cf-sdk"];
        if (handler.files) [config setURLSchemeHandler:handler forURLScheme:@"cf-package"];
        config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
        NSMutableDictionary *mount = [[packet mutableCopy] autorelease];
        [mount removeObjectForKey:@"assets"];
        packet = mount;
    }
    [config.userContentController addScriptMessageHandler:self name:@"pagePort"];
    CFPageView *page = [[[CFPageView alloc] initWithFrame:NSZeroRect configuration:config] autorelease];
    page.pageID = packet[@"id"];
    page.mount = packet;
    page.documentOnly = packet[@"srcDoc"] != nil;
    page.hidden = YES;
    page.navigationDelegate = self;
    self.pages[page.pageID] = page;
    [self.superview addSubview:page positioned:NSWindowBelow relativeTo:self.shell];
    if (self.capture && !cfIgnoreOcclusion(page)) {
        [self tellShell:page packet:@{@"type":@"failed"}];
        return;
    }
    [page loadHTMLString:self.document baseURL:nil];
}

- (void)layoutPage:(CFPageView *)page packet:(NSDictionary *)packet {
    CGFloat zoom = self.shell.pageZoom;
    NSRect box = boundsOf(packet, zoom);
    if (!self.shell.isFlipped) box.origin.y = NSHeight(self.shell.bounds) - NSMaxY(box);
    // Preserve the last viewport while parked. Resizing a virtual list
    // to zero can discard its measurements and change the scroll offset.
    if (!NSIsEmptyRect(box)) {
        page.frame = [self.shell convertRect:box toView:self.superview];
        if (page.pageZoom != zoom) page.pageZoom = zoom;
    }
    page.hidden = NSIsEmptyRect(box);
    page.blocked = [packet[@"blocked"] boolValue];
    page.exclusions = packet[@"exclude"];
    if (page.hidden || page.blocked) {
        page.lastInput = 0;
        page.entered = NO;
        if (hasKeyboard(page)) [self.window makeFirstResponder:self.shell];
    }
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    // Both documents contain untrusted frames. Only the app's main document
    // can configure a pane. Only the wrapper can report a page message.
    if (!message.frameInfo.isMainFrame || ![message.body isKindOfClass:NSDictionary.class]) return;
    NSDictionary *packet = message.body;
    NSString *type = packet[@"type"];
    if (message.webView == self.shell) {
        NSString *key = packet[@"id"];
        if (![key isKindOfClass:NSString.class] || key.length == 0) return;
        CFPageView *page = self.pages[key];
        if ([type isEqual:@"mount"]) {
            [self closePage:page];
            if (!self.capture || packet[@"srcDoc"]) [self mountPage:packet];
        } else if (page) {
            if ([type isEqual:@"close"]) [self closePage:page];
            else if ([type isEqual:@"layout"]) [self layoutPage:page packet:packet];
            else if ([type isEqual:@"shell"] && hasKeyboard(page)) {
                page.entered = NO;
                [self.window makeFirstResponder:self.shell];
            }
            else if ([type isEqual:@"focus"] && !self.capture && !page.blocked && !page.hidden) {
                if (!self.tabAt || NSProcessInfo.processInfo.systemUptime - self.tabAt > 0.25) return;
                self.tabAt = 0;
                page.entered = YES;
                [self.window makeFirstResponder:page];
                deliver(page, packet);
            } else if ([type isEqual:@"post"] || [type isEqual:@"theme"]) deliver(page, packet);
        }
        return;
    }
    if (![message.webView isKindOfClass:CFPageView.class]) return;
    CFPageView *page = (CFPageView *)message.webView;
    if ([type isEqual:@"leave"]) {
        if (!hasKeyboard(page) || page.blocked || page.hidden) return;
        page.entered = NO;
        [self.window makeFirstResponder:self.shell];
    } else if ([type isEqual:@"ready"] && page.mount) {
        deliver(page, page.mount);
        page.mount = nil;
    }
    [self tellShell:page packet:packet];
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    CFPageView *page = (CFPageView *)webView;
    NSString *url = action.request.URL.absoluteString;
    BOOL allowed = action.targetFrame && (action.targetFrame.mainFrame
        ? page.mount != nil && [url isEqual:@"about:blank"]
        : !page.documentOnly || [url isEqual:@"about:srcdoc"]);
    decide(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view {
    [self tellShell:(CFPageView *)view packet:@{@"type":@"failed"}];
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

// The process owns a single source. Resolve windows at delivery time so
// the handler never keeps a window, a shell or a plugin document alive.
static void releaseParkedPages(void) {
    for (NSWindow *window in NSApp.windows) {
        CFPageRouter *router = routerFor(window);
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
    return router.capture && page.documentOnly && !page.hidden && !page.blocked ? page : nil;
}

void cfClearShotPages(void *window) {
    CFPageRouter *router = routerFor((__bridge NSWindow *)window);
    if (!router.capture) return;
    for (CFPageView *page in router.pages.allValues) [router closePage:page];
}

int cfInstallPages(void *window, const char *document, bool capture) {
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
        [win.contentView addSubview:router positioned:NSWindowAbove relativeTo:shell];
        [shell.configuration.userContentController addScriptMessageHandler:router name:@"pageViews"];
        [shell evaluateJavaScript:@"window.dispatchEvent(new Event('cf-page-available'))" completionHandler:nil];
        return 1;
    }
    return 0;
}
