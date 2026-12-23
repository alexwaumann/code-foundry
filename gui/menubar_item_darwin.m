#import <Cocoa/Cocoa.h>
#include "menubar_item_darwin.h"

// Go's (menubar_item_export_darwin.go).
extern void cfMenuBarFill(void* menu);
extern void cfMenuBarOpened(int open);
extern void cfMenuBarPicked(long tag);

// CFMenuBarItem owns the status item. AppKit tracks its menu, so a click on it neither activates
// the app nor takes the keyboard from the window in front.
@interface CFMenuBarItem : NSObject <NSMenuDelegate>
@property (retain) NSStatusItem* item;
@property (assign) BOOL open;
@end

@implementation CFMenuBarItem

- (void)menuNeedsUpdate:(NSMenu*)menu {
	if (self.open) return;
	[menu removeAllItems];
	cfMenuBarFill(menu);
}

- (void)menuWillOpen:(NSMenu*)menu {
	self.open = YES;
	cfMenuBarOpened(1);
}

- (void)menuDidClose:(NSMenu*)menu {
	self.open = NO;
	cfMenuBarOpened(0);
	// A closed menu keeps no dictated words. Not before the item that was picked has been sent,
	// which comes after this.
	dispatch_async(dispatch_get_main_queue(), ^{
		if (!self.open) [menu removeAllItems];
	});
}

- (void)picked:(NSMenuItem*)sender {
	cfMenuBarPicked(sender.tag);
}

@end

static CFMenuBarItem* cfMenuBar;

void cfMenuBarItemShow(bool on, const void* icon, int length) {
	if (cfMenuBar == nil) {
		if (!on) return;
		cfMenuBar = [[CFMenuBarItem alloc] init];
		cfMenuBar.item = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
		NSImage* image = [[[NSImage alloc] initWithData:[NSData dataWithBytes:icon length:length]] autorelease];
		CGFloat side = [NSStatusBar systemStatusBar].thickness;
		image.size = NSMakeSize(side, side);
		image.template = YES;
		cfMenuBar.item.button.image = image;
		cfMenuBar.item.button.accessibilityLabel = @"Code Foundry";
		NSMenu* menu = [[[NSMenu alloc] init] autorelease];
		menu.autoenablesItems = NO;
		menu.delegate = cfMenuBar;
		cfMenuBar.item.menu = menu;
	}
	cfMenuBar.item.visible = on;
}

void* cfMenuBarAdd(void* to, const char* title, const char* key, unsigned long modifiers, int flags, long tag) {
	NSMenu* menu = to;
	if (title == NULL) {
		[menu addItem:[NSMenuItem separatorItem]];
		return NULL;
	}
	// A nil title would raise.
	NSMenuItem* item = [menu addItemWithTitle:[NSString stringWithUTF8String:title] ?: @"" action:NULL keyEquivalent:@""];
	item.tag = tag;
	item.enabled = (flags & cfMenuItemDisabled) == 0;
	item.state = flags & cfMenuItemChecked ? NSControlStateValueOn : NSControlStateValueOff;
	if (flags & cfMenuItemSubmenu) {
		NSMenu* submenu = [[[NSMenu alloc] init] autorelease];
		submenu.autoenablesItems = NO;
		item.submenu = submenu;
		return submenu;
	}
	item.target = cfMenuBar;
	item.action = @selector(picked:);
	if (key[0] != 0) {
		item.keyEquivalent = [NSString stringWithUTF8String:key] ?: @"";
		item.keyEquivalentModifierMask = modifiers;
	}
	return NULL;
}
