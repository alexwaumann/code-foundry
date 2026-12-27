package main

import "C"

// cfHoldsQuit is asked by the applicationShouldTerminate: that terminate_darwin.go puts on
// Wails's delegate (a file with C definitions in its preamble cannot also export): 1 holds the
// quit that macOS sends with `reason`, 0 leaves it to Wails.
//
//export cfHoldsQuit
func cfHoldsQuit(reason C.uint) C.int {
	if q := terminateGate.Load(); q != nil && q.holds(uint32(reason)) {
		return 1
	}
	return 0
}
