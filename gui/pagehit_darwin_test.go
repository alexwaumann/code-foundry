package main

import "testing"

// A paused video in a page's full screen gets VisionKit's overlay over the whole web view, which
// took every click from the player's controls (cfPageHit in pageview_darwin.m). The page takes
// what lands on it, only while it is in full screen and only for an overlay inside itself.
func TestPageInFullscreenTakesWhatLandsOnImageAnalysis(t *testing.T) {
	const (
		inOverlay = iota
		overlay
		beside
		aboveThePage
	)
	for _, tc := range []struct {
		name       string
		where      int
		fullscreen bool
		missing    bool
		page       bool
	}{
		{"a view in the overlay, in full screen", inOverlay, true, false, true},
		{"the overlay itself, in full screen", overlay, true, false, true},
		{"a view in the overlay, not in full screen", inOverlay, false, false, false},
		{"the page's own view beside the overlay", beside, true, false, false},
		{"an overlay that holds the page rather than lies in it", aboveThePage, true, false, false},
		{"a macOS without VisionKit's class", inOverlay, true, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := pageTakesHit(tc.where, tc.fullscreen, tc.missing); got != tc.page {
				t.Fatalf("the page takes the hit: %v, want %v", got, tc.page)
			}
		})
	}
}
