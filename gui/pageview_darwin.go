package main

/*
#cgo LDFLAGS: -framework Cocoa -framework WebKit -framework QuartzCore
#include <stdlib.h>
#include <stdbool.h>
extern int cfInstallPages(void *window, const char *document, const char *direct, const char *fullscreenExit, bool capture);
*/
import "C"

import (
	_ "embed"
	"unsafe"
)

//go:embed pageframe.html
var pageFrameDocument string

//go:embed frontend/src/components/plugin/pageHost.js
var directPluginScript string

//go:embed pagefullscreen.js
var fullscreenExitScript string

// installPageViews enables interactive pages in the main window.
func installPageViews(window unsafe.Pointer) bool {
	return installPageRouter(window, false)
}

// The offscreen window uses the same package loader, without input routing.
func installPageRouter(window unsafe.Pointer, capture bool) bool {
	doc := C.CString(pageFrameDocument)
	defer C.free(unsafe.Pointer(doc))
	direct := C.CString(directPluginScript)
	defer C.free(unsafe.Pointer(direct))
	exit := C.CString(fullscreenExitScript)
	defer C.free(unsafe.Pointer(exit))
	return C.cfInstallPages(window, doc, direct, exit, C.bool(capture)) != 0
}
