package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>
#include <stdlib.h>
#include <string.h>

// cfTrimPageMenu is pageview_darwin.m's.
extern void cfTrimPageMenu(NSMenu *menu);

// cfTrimmedMenu builds a menu of `items`, one a line ("-" for a separator, "~" for an item with no
// identifier, else an item with that identifier), trims it as a page's is, and returns what is
// left the same way (malloc'd).
static char *cfTrimmedMenu(const char *items) {
	@autoreleasepool {
		NSMenu *menu = [[[NSMenu alloc] initWithTitle:@""] autorelease];
		for (NSString *s in [[NSString stringWithUTF8String:items] componentsSeparatedByString:@"\n"]) {
			if (s.length == 0) continue;
			if ([s isEqualToString:@"-"]) {
				[menu addItem:[NSMenuItem separatorItem]];
				continue;
			}
			NSMenuItem *item = [[[NSMenuItem alloc] initWithTitle:s action:NULL keyEquivalent:@""] autorelease];
			if (![s isEqualToString:@"~"]) item.identifier = s;
			[menu addItem:item];
		}
		cfTrimPageMenu(menu);
		NSMutableArray *left = [NSMutableArray array];
		for (NSMenuItem *item in menu.itemArray) [left addObject:item.isSeparatorItem ? @"-" : (item.identifier ?: @"~")];
		return strdup([left componentsJoinedByString:@"\n"].UTF8String);
	}
}
*/
import "C"

import (
	"strings"
	"unsafe"
)

// trimPageMenu is what is left of a page's context menu of `items` (identifiers, "-" for a
// separator, "~" for an item with none) once it is trimmed as it opens (cfTrimPageMenu).
func trimPageMenu(items []string) []string {
	in := C.CString(strings.Join(items, "\n"))
	defer C.free(unsafe.Pointer(in))
	out := C.cfTrimmedMenu(in)
	defer C.free(unsafe.Pointer(out))
	if s := C.GoString(out); s != "" {
		return strings.Split(s, "\n")
	}
	return nil
}
