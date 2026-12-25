//go:build darwin && cgo

package netpath

/*
#cgo LDFLAGS: -framework Network
#include <Network/Network.h>
#include <dispatch/dispatch.h>
#include <stdint.h>

extern void cfNetpathUpdate(uintptr_t h, int status);
extern void cfNetpathCancelled(uintptr_t h);

// cfNetpathStart follows the default network path on a serial queue of its own: each update
// goes to cfNetpathUpdate, and the end of the monitor to cfNetpathCancelled.
static nw_path_monitor_t cfNetpathStart(uintptr_t h) {
	nw_path_monitor_t m = nw_path_monitor_create();
	dispatch_queue_t q = dispatch_queue_create("code-foundry.netpath", DISPATCH_QUEUE_SERIAL);
	nw_path_monitor_set_queue(m, q);
	dispatch_release(q); // the monitor keeps it
	nw_path_monitor_set_update_handler(m, ^(nw_path_t path) { cfNetpathUpdate(h, (int)nw_path_get_status(path)); });
	nw_path_monitor_set_cancel_handler(m, ^{ cfNetpathCancelled(h); });
	nw_path_monitor_start(m);
	return m;
}

static void cfNetpathStop(nw_path_monitor_t m) {
	nw_path_monitor_cancel(m);
	nw_release(m);
}
*/
import "C"

import "runtime/cgo"

// stateOf is what nw_path_get_status means here.
func stateOf(status C.int) State {
	switch status {
	case C.nw_path_status_satisfied:
		return Online
	case C.nw_path_status_unsatisfied, C.nw_path_status_satisfiable:
		return Offline
	}
	return Unknown // nw_path_status_invalid
}

//export cfNetpathUpdate
func cfNetpathUpdate(h C.uintptr_t, status C.int) {
	cgo.Handle(h).Value().(func(State))(stateOf(status))
}

//export cfNetpathCancelled
func cfNetpathCancelled(h C.uintptr_t) {
	cgo.Handle(h).Delete()
}

// startPath calls set with each state of the path until the returned stop is called. The
// calls come one at a time, on the monitor's queue.
func startPath(set func(State)) (stop func()) {
	h := cgo.NewHandle(set)
	m := C.cfNetpathStart(C.uintptr_t(h))
	return func() { C.cfNetpathStop(m) }
}
