package main

import "C"

// cfPanelClickedAway is called by the click monitor in panel_darwin.go (a file with C definitions
// in its preamble cannot also export), on the main thread, which a panel's calls wait on.
//
//export cfPanelClickedAway
func cfPanelClickedAway() {
	if left := panelLeft.Load(); left != nil {
		go (*left)()
	}
}
