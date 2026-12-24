package listpage_test

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/listpage"
)

type item struct {
	id string
	at time.Time
}

func TestAfter(t *testing.T) {
	at := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	all := []item{
		{"n-a", at}, {"n-b", at.Add(-time.Minute)}, {"n-c", at.Add(-time.Minute)}, {"n-d", at.Add(-time.Hour)},
	}
	key := func(i item) (time.Time, string) { return i.at, i.id }
	ids := func(list []item) string {
		var out []string
		for _, i := range list {
			out = append(out, i.id)
		}
		return strings.Join(out, ",")
	}
	pages := func(list []item, limit int) (out []string) {
		after := ""
		for {
			page, next, err := listpage.After(list, key, after, limit)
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
		list  []item
		limit int
		want  []string
	}{
		{"one page", all, 10, []string{"n-a,n-b,n-c,n-d"}},
		{"exactly one page", all, 4, []string{"n-a,n-b,n-c,n-d"}},
		{"between two of the same time", all, 2, []string{"n-a,n-b", "n-c,n-d"}},
		{"one each", all, 1, []string{"n-a", "n-b", "n-c", "n-d"}},
		{"none", nil, 3, []string{""}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := pages(tt.list, tt.limit); !slices.Equal(got, tt.want) {
				t.Errorf("pages = %q, want %q", got, tt.want)
			}
		})
	}

	// One that came since the first page is first and moves none of the rest.
	_, next, _ := listpage.After(all, key, "", 2)
	later := append([]item{{"n-z", at.Add(time.Hour)}}, all...)
	if page, _, _ := listpage.After(later, key, next, 2); ids(page) != "n-c,n-d" {
		t.Errorf("after a new one, the second page = %s", ids(page))
	}
	for _, after := range []string{"n-a", "x.n-a", "1.", "."} {
		if _, _, err := listpage.After(all, key, after, 2); err == nil {
			t.Errorf("after %q: no error", after)
		}
	}
}
