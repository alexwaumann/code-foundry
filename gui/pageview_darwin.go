package main

/*
#cgo LDFLAGS: -framework Cocoa -framework WebKit
#include <stdlib.h>
extern int cfInstallPages(void *window, const char *document);
*/
import "C"

import (
	_ "embed"
	"unsafe"
)

//go:embed pageframe.html
var pageFrameDocument string

// installPageViews attaches the native page router only to the main Wails window,
// after its own web view has been configured. It never runs in a shot or overlay.
func installPageViews(window unsafe.Pointer) bool {
	doc := C.CString(pageFrameDocument)
	defer C.free(unsafe.Pointer(doc))
	return C.cfInstallPages(window, doc) != 0
}
