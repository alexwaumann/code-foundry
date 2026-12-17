package ember

import (
	"testing"
	"time"
)

// Check names the field that is wrong: the command turns it into its flag, the read into its
// argument, so both refuse the same query in the same words.
func TestFollowUpQueryCheck(t *testing.T) {
	for _, tc := range []struct {
		name  string
		q     FollowUpQuery
		field string
	}{
		{"nothing given", FollowUpQuery{}, ""},
		{"all of it", FollowUpQuery{State: "scheduled", Zone: "America/Chicago", Day: "2027-03-18", From: "08:00", To: "12:00", Exclude: []string{"release"}, MoveTo: "2027-03-19"}, ""},
		{"today", FollowUpQuery{Day: "today"}, ""},
		{"tomorrow", FollowUpQuery{Day: "tomorrow"}, ""},
		{"a blank title", FollowUpQuery{Title: "  "}, "title"},
		{"a blank exclusion", FollowUpQuery{Exclude: []string{"x", " "}}, "exclude"},
		{"an unknown zone", FollowUpQuery{Zone: "Mars/Base"}, "zone"},
		{"no day", FollowUpQuery{Day: "someday"}, "day"},
		{"a clock without minutes", FollowUpQuery{From: "8"}, "from"},
		{"a clock past the day", FollowUpQuery{To: "25:00"}, "to"},
		{"an end before the start", FollowUpQuery{From: "12:00", To: "08:00"}, "to"},
		{"an end at the start", FollowUpQuery{From: "08:00", To: "08:00"}, "to"},
		{"a move of what ran", FollowUpQuery{State: "delivered", MoveTo: "2027-03-19"}, "state"},
		{"a move to no day", FollowUpQuery{MoveTo: "Friday"}, "moveTo"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			field, err := tc.q.Check()
			if field != tc.field || (err == nil) != (tc.field == "") {
				t.Errorf("Check() = %q, %v; want the field %q", field, err, tc.field)
			}
		})
	}
}

// A query of today or tomorrow, or of a move, changes with the clock: a watch of it reads again
// then.
func TestFollowUpQueryNextChange(t *testing.T) {
	chicago, err := time.LoadLocation("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	// 22:30 on the 17th in Chicago, 04:30 on the 18th in UTC.
	now := time.Date(2026, 12, 17, 22, 30, 0, 0, chicago)
	s := &Snapshot{FollowUps: []FollowUp{
		{ID: "f-1", State: "scheduled", At: time.Date(2026, 12, 17, 23, 0, 0, 0, chicago), Revision: 1},
		{ID: "f-2", State: "scheduled", At: time.Date(2026, 12, 17, 9, 0, 0, 0, chicago), Revision: 1},
		{ID: "f-3", State: "delivered", At: time.Date(2026, 12, 17, 8, 0, 0, 0, chicago), Revision: 2},
	}}
	for _, tc := range []struct {
		name string
		q    FollowUpQuery
		want time.Time // zero for none
	}{
		{"all of them", FollowUpQuery{}, time.Time{}},
		{"a day of its own", FollowUpQuery{Day: "2026-12-17"}, time.Time{}},
		{"today, in the user's zone", FollowUpQuery{Day: "today"}, time.Date(2026, 12, 18, 0, 0, 0, 0, chicago)},
		{"tomorrow, in the user's zone", FollowUpQuery{Day: "tomorrow"}, time.Date(2026, 12, 18, 0, 0, 0, 0, chicago)},
		{"today in another zone", FollowUpQuery{Day: "today", Zone: "UTC"}, time.Date(2026, 12, 19, 0, 0, 0, 0, time.UTC)},
		{"a move: its first new time", FollowUpQuery{Day: "2026-12-17", MoveTo: "2026-12-18"}, time.Date(2026, 12, 18, 9, 0, 0, 0, chicago)},
		{"a move of today: midnight first", FollowUpQuery{Day: "today", From: "23:00", MoveTo: "2026-12-19"}, time.Date(2026, 12, 18, 0, 0, 0, 0, chicago)},
		{"a move whose new time comes first", FollowUpQuery{From: "22:00", To: "23:30", MoveTo: "2026-12-17"}, time.Date(2026, 12, 17, 23, 0, 0, 0, chicago)},
		{"a move already refused", FollowUpQuery{MoveTo: "2026-12-16"}, time.Time{}},
		{"a query that is wrong", FollowUpQuery{Day: "today", Zone: "Mars/Base"}, time.Time{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			at, ok := tc.q.NextChange(s, now)
			if ok != !tc.want.IsZero() || ok && !at.Equal(tc.want) {
				t.Errorf("NextChange() = %v, %v; want %v", at, ok, tc.want)
			}
		})
	}
}
