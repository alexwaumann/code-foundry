//go:build mcp

package main

import (
	"errors"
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
