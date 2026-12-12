package main

/*
#cgo LDFLAGS: -framework Cocoa -framework WebKit
#include <stdlib.h>
#include <stdbool.h>
extern int cfInstallPages(void *window, const char *document, bool capture);
*/
import "C"

import (
	_ "embed"
	"unsafe"
)

//go:embed pageframe.html
var pageFrameDocument string

// installPageViews enables interactive pages in the main window.
func installPageViews(window unsafe.Pointer) bool {
	return installPageRouter(window, false)
}

// The offscreen window uses the same package loader, without input routing.
func installPageRouter(window unsafe.Pointer, capture bool) bool {
	doc := C.CString(pageFrameDocument)
	defer C.free(unsafe.Pointer(doc))
	return C.cfInstallPages(window, doc, C.bool(capture)) != 0
}
