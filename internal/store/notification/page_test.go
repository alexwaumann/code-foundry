package notification_test

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/notification"
)

func TestClosedPage(t *testing.T) {
	at := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	// As List gives them: the latest change first, the same time by id.
	closed := []notification.Notification{
		{ID: "n-a", UpdatedAt: at}, {ID: "n-b", UpdatedAt: at.Add(-time.Minute)}, {ID: "n-c", UpdatedAt: at.Add(-time.Minute)},
		{ID: "n-d", UpdatedAt: at.Add(-time.Hour)},
	}
	key := func(n notification.Notification) (time.Time, string) { return n.UpdatedAt, n.ID }
	ids := func(ns []notification.Notification) string {
		var out []string
		for _, n := range ns {
			out = append(out, n.ID)
		}
		return strings.Join(out, ",")
	}
	pages := func(list []notification.Notification, limit int) (out []string) {
		after := ""
		for {
			page, next, err := notification.ClosedPage(list, key, after, limit)
			if err != nil {
				t.Fatal(err)
			}
			out = append(out, ids(page))
			if next == "" {
				return out
			}
			after = next
		}
	}
	for _, tt := range []struct {
		name  string
		list  []notification.Notification
		limit int
		want  []string
	}{
		{"one page", closed, 10, []string{"n-a,n-b,n-c,n-d"}},
		{"exactly one page", closed, 4, []string{"n-a,n-b,n-c,n-d"}},
		{"between two of the same time", closed, 2, []string{"n-a,n-b", "n-c,n-d"}},
		{"one each", closed, 1, []string{"n-a", "n-b", "n-c", "n-d"}},
		{"none", nil, 3, []string{""}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := pages(tt.list, tt.limit); !slices.Equal(got, tt.want) {
				t.Errorf("pages = %q, want %q", got, tt.want)
			}
		})
	}

	// One that closed since the first page comes first and moves none of the rest.
	_, next, _ := notification.ClosedPage(closed, key, "", 2)
	later := append([]notification.Notification{{ID: "n-z", UpdatedAt: at.Add(time.Hour)}}, closed...)
	if page, _, _ := notification.ClosedPage(later, key, next, 2); ids(page) != "n-c,n-d" {
		t.Errorf("after a new one closed, the second page = %s", ids(page))
	}
	for _, after := range []string{"n-a", "x.n-a", "1.", "."} {
		if _, _, err := notification.ClosedPage(closed, key, after, 2); err == nil {
			t.Errorf("after %q: no error", after)
		}
	}
}
