package main

import (
	"testing"
	"time"
)

func TestDue(t *testing.T) {
	began := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	gap := 2 * time.Hour
	green := &result{SHA: "aaa", Green: true, At: began}
	red := &result{SHA: "aaa", Green: false, At: began}
	for _, tc := range []struct {
		name string
		last *result
		head string
		now  time.Time
		want bool
	}{
		{"never swept", nil, "aaa", began, true},
		{"head swept green", green, "aaa", began.Add(5 * time.Hour), false},
		{"head swept red", red, "aaa", began.Add(5 * time.Hour), false},
		{"moved within the gap after green", green, "bbb", began.Add(gap - time.Minute), false},
		{"moved, gap over after green", green, "bbb", began.Add(gap), true},
		{"moved long after green", green, "bbb", began.Add(9 * time.Hour), true},
		{"moved right after red", red, "bbb", began.Add(time.Minute), true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := due(tc.last, tc.head, tc.now, gap); got != tc.want {
				t.Errorf("due = %v, want %v", got, tc.want)
			}
		})
	}
	// No gap: every new head, as before.
	if !due(green, "bbb", began, 0) {
		t.Error("with no gap a new head is due at once")
	}
}
