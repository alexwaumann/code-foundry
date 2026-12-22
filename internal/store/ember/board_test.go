package ember

import (
	"strings"
	"testing"
	"time"
)

func TestSelectBoard(t *testing.T) {
	day := 24 * time.Hour
	closed := func(id, parent string, ago time.Duration) Task {
		return Task{ID: id, ParentID: parent, Title: id, State: StateDone, DoneAt: today.Add(-ago)}
	}
	tasks := []Task{
		{ID: "open", State: StateDoing},
		closed("open/old", "open", 9*day),
		closed("today", "", 0),
		{ID: "today/cancelled", ParentID: "today", State: StateCancelled, UpdatedAt: today.Add(-3 * day)},
		closed("yesterday", "", day),
		{ID: "dropped", State: StateCancelled, UpdatedAt: today.Add(-2 * day)},
		closed("old", "", 9*day),
		closed("old/late", "old", 2*day),
		{ID: "last", State: StateTodo},
	}
	date := func(ago time.Duration) string { return today.Add(-ago).Format(time.DateOnly) }
	tests := []struct {
		name string
		f    Search
		want string
		done string // those the Done section has
	}{
		{"today", Search{}, "open open/old today today/cancelled last", "today today/cancelled"},
		{"from a day", Search{From: date(day)}, "open open/old today today/cancelled yesterday last", "today today/cancelled yesterday"},
		{"up to a day, a piece brings its task", Search{To: date(2 * day)}, "open open/old today today/cancelled dropped old old/late last", "open/old today today/cancelled dropped old old/late"},
		{"those closed last", Search{From: date(9 * day), Limit: 2}, "open open/old today today/cancelled yesterday last", "open/old today today/cancelled yesterday"},
		{"a day of none", Search{From: date(5 * day), To: date(4 * day)}, "open open/old last", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := SelectBoard(tasks, tt.f, now)
			var got, done []string
			for _, task := range b.Tasks {
				got = append(got, task.ID)
				if b.done[task.ID] {
					done = append(done, task.ID)
				}
			}
			if s := strings.Join(got, " "); s != tt.want {
				t.Errorf("shows %s, want %s", s, tt.want)
			}
			if s := strings.Join(done, " "); s != tt.done {
				t.Errorf("done %s, want %s", s, tt.done)
			}
			if b.Total != len(tasks) {
				t.Errorf("total = %d", b.Total)
			}
		})
	}
	// A day is the user's: 02:00 UTC is the evening before in Chicago.
	chicago := time.FixedZone("CDT", -5*3600)
	late := []Task{{ID: "a", State: StateDone, DoneAt: time.Date(2026, 10, 20, 2, 0, 0, 0, utc)}}
	if b := SelectBoard(late, Search{}, now.In(chicago)); len(b.Tasks) != 0 {
		t.Errorf("closed on the evening before, and shown today: %+v", b.Tasks)
	}
	text := SelectBoard(tasks, Search{From: date(9 * day)}, now).Text(nil, now, utc)
	if !strings.Contains(text, "\n## Done\n") || strings.Contains(text, "Not shown") || !strings.Contains(text, "- dropped ") {
		t.Errorf("board of some days:\n%s", text)
	}
}
