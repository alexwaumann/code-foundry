package ember

import "testing"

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
