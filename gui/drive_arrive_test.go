//go:build mcp

package main

import (
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"
)

func TestDriveArrive(t *testing.T) {
	keys := driveInput{"keydown", "keyup", 2}
	none := driveCounts{"keydown": 5, "keyup": 5}
	for name, tc := range map[string]struct {
		reads [][]driveCounts
		want  error
		polls int
	}{
		"at once":                {[][]driveCounts{{{"keydown": 7, "keyup": 7}, {}}}, nil, 1},
		"late":                   {[][]driveCounts{{none, {}}, {{"keydown": 6, "keyup": 6}, {}}, {{"keydown": 7, "keyup": 7}, {}}}, nil, 3},
		"over two documents":     {[][]driveCounts{{{"keydown": 6, "keyup": 6}, {"keydown": 1, "keyup": 1}}}, nil, 1},
		"the page went away":     {[][]driveCounts{{none, {}}, {nil, {}}}, nil, 2},
		"the last part is taken": {[][]driveCounts{{{"keydown": 7, "keyup": 6}, {}}}, nil, 16},
		"dropped":                {[][]driveCounts{{none, {}}}, errNotArrived, 102},
		"half of it":             {[][]driveCounts{{{"keydown": 6, "keyup": 6}, {}}}, errNotArrived, 102},
	} {
		t.Run(name, func(t *testing.T) {
			polls := 0
			err := keys.await([]driveCounts{none, {}}, func() []driveCounts {
				polls++
				return tc.reads[min(polls, len(tc.reads))-1]
			}, func(time.Duration) {})
			if !errors.Is(err, tc.want) || polls != tc.polls {
				t.Errorf("%v after %d reads, want %v after %d", err, polls, tc.want, tc.polls)
			}
		})
	}
}

func TestDriveChordInput(t *testing.T) {
	for chord, want := range map[string]driveInput{
		"a":              {"keydown", "keyup", 1},
		"down*5":         {"keydown", "keydown", 5},
		"cmd+g":          {"keydown", "keyup", 1},
		"cmd+g*10":       {"keydown", "keyup", 1}, // the app takes every one of them
		"shift+cmd+g*10": {"keydown", "keyup", 1},
	} {
		events, err := driveChord(chord)
		if err != nil {
			t.Fatal(err)
		}
		if got := driveChordInput(events); got != want {
			t.Errorf("%s: %v, want %v", chord, got, want)
		}
	}
}

// A page's dialog is a window over the whole app that gets the input while it is on screen: a
// command counts it there, or it would say that input it delivered did not arrive.
func TestDriveViewsOfAPageDialog(t *testing.T) {
	page := DrivePage{ID: "p1", X: 250, Y: 90, W: 800, H: 600, Blocked: true}
	dialog := DriveDialog{ID: "p1/d1", X: 0, Y: 0, W: 1200, H: 800, Keyboard: true}
	ids := func(views []driveView) (out []string) {
		for _, v := range views {
			id := v.id
			if v.at != nil {
				id += fmt.Sprintf("@%g,%g", v.at.X, v.at.Y)
			}
			out = append(out, id)
		}
		return out
	}
	hidden := dialog
	hidden.Hidden, hidden.Keyboard = true, false
	for name, tc := range map[string]struct {
		dialogs   []DriveDialog
		at, keys  []string
		whichPage string
	}{
		"on screen": {[]DriveDialog{dialog}, []string{"@600,300", "p1/d1@600,300"}, []string{"", "p1/d1"}, "p1/d1"},
		// One of the app's dialogs over it has the input, in the app's document.
		"out of sight": {[]DriveDialog{hidden}, []string{"@600,300"}, []string{""}, "p1"},
		"none":         {nil, []string{"@600,300"}, []string{""}, "p1"},
	} {
		t.Run(name, func(t *testing.T) {
			w := DriveWindow{Pages: []DrivePage{page}, Dialogs: tc.dialogs}
			if got := ids(w.viewsAt(DrivePoint{X: 600, Y: 300})); !slices.Equal(got, tc.at) {
				t.Errorf("a click counts in %v, want %v", got, tc.at)
			}
			if got := ids(w.keyboardViews()); !slices.Equal(got, tc.keys) {
				t.Errorf("keys count in %v, want %v", got, tc.keys)
			}
			if p, err := w.page("-"); err != nil || p.ID != tc.whichPage {
				t.Errorf(`page "-" is %q (%v), want %q`, p.ID, err, tc.whichPage)
			}
		})
	}
}
