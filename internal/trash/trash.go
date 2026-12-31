// Package trash moves files and folders to the macOS Trash, as Finder's Move to Trash does, so
// that what the app deletes for the user can be taken back.
//
// It asks NSFileManager, which needs no permission: no privacy prompt, no Automation prompt (as
// asking Finder would). On another volume the item goes to that volume's own Trash, which the
// Dock's Trash shows too, and Finder's Put Back finds where it came from. Where a volume has no
// Trash (a read-only or a network volume), nothing moves.
package trash

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Foundation
#import <Foundation/Foundation.h>
#include <stdlib.h>

// cfTrash moves path to the Trash. On success it returns where the item went; on failure NULL,
// with the error's code and its description in *msg (both strdup'd).
static char* cfTrash(const char* path, long* code, char** msg) {
	@autoreleasepool {
		NSURL* url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
		NSURL* went = nil;
		NSError* err = nil;
		if (![[NSFileManager defaultManager] trashItemAtURL:url resultingItemURL:&went error:&err]) {
			*code = err.code;
			*msg = strdup((err.localizedDescription ?: @"unknown error").UTF8String);
			return NULL;
		}
		return strdup((went.path ?: @"").UTF8String);
	}
}
*/
import "C"

import (
	"errors"
	"fmt"
	"testing"
	"unsafe"
)

// ErrNoTrash: the item's volume has no Trash, so it was not moved (NSFeatureUnsupportedError).
var ErrNoTrash = errors.New("its volume has no Trash")

// errInTest refuses a test's move to the user's own Trash.
var errInTest = errors.New("a test does not move anything to the user's Trash: give the store a move of its own " +
	"(newproject.Options.Trash, daemon.Options.Trash)")

// nsFeatureUnsupported is NSFeatureUnsupportedError: "the volume doesn't have one".
const nsFeatureUnsupported = 3328

// Move moves path to the Trash and says where it went there. On an error nothing has moved.
func Move(path string) (string, error) {
	// A test that forgot its own move would fill the Trash of whoever runs it.
	if testing.Testing() {
		return "", errInTest
	}
	p := C.CString(path)
	defer C.free(unsafe.Pointer(p))
	var code C.long
	var msg *C.char
	went := C.cfTrash(p, &code, &msg)
	if went == nil {
		defer C.free(unsafe.Pointer(msg))
		if code == nsFeatureUnsupported {
			return "", fmt.Errorf("move %s to the Trash: %w", path, ErrNoTrash)
		}
		return "", fmt.Errorf("move %s to the Trash: %s", path, C.GoString(msg))
	}
	defer C.free(unsafe.Pointer(went))
	return C.GoString(went), nil
}
