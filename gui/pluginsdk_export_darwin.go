package main

/*
#include <stdlib.h>
*/
import "C"

import (
	"unsafe"

	"github.com/alexwaumann/code-foundry/internal/pagelib"
)

// cfPluginAsset copies only the requested module into an NSData-owned buffer.
// The app already embeds the UI library. No SDK bytes cross a surface stream.
//
//export cfPluginAsset
func cfPluginAsset(path *C.char, size *C.size_t) unsafe.Pointer {
	data := pagelib.PluginAsset(C.GoString(path))
	if len(data) == 0 {
		return nil
	}
	*size = C.size_t(len(data))
	return C.CBytes(data)
}
