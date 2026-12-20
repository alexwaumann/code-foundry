//go:build mcp

package main

// #include <stdint.h>
import "C"

// cfDriveDone ends a request of drive_darwin.m (a file with C declarations of it cannot export it).
//
//export cfDriveDone
func cfDriveDone(token C.uintptr_t, result, why *C.char) {
	var reason string
	if why != nil {
		reason = C.GoString(why)
	}
	driveDone(uintptr(token), []byte(C.GoString(result)), reason)
}
