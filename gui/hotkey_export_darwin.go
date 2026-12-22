package main

// #include <stdint.h>
import "C"

import "time"

// cfHotKeyEvent is called by the handler in hotkey_darwin.go (a file with C definitions in its
// preamble cannot also export), on the main thread.
//
//export cfHotKeyEvent
func cfHotKeyEvent(down C.int, ns C.uint64_t) {
	if fn := hotKeyEvents.Load(); fn != nil {
		(*fn)(down != 0, time.Duration(ns))
	}
}
