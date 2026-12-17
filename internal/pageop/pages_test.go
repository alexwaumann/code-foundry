package pageop

import "testing"

// A limit is held to its range here too, as not every caller goes through a page's checks.
func TestCheckLimit(t *testing.T) {
	for _, tc := range []struct {
		given, want int
		err         string
	}{
		{0, 20, ""},
		{1, 1, ""},
		{200, 200, ""},
		{201, 201, "limit is at most 200"},
		{-1, -1, "limit is at least 1"},
		{-9999999999, -9999999999, "limit is at least 1"},
	} {
		limit := tc.given
		err := checkLimit(&limit, 20, 200)
		if got := ""; err != nil {
			got = err.Error()
			if got != tc.err {
				t.Errorf("%d: %q, want %q", tc.given, got, tc.err)
			}
		} else if tc.err != "" {
			t.Errorf("%d: no error, want %q", tc.given, tc.err)
		}
		if err == nil && limit != tc.want {
			t.Errorf("%d: limit %d, want %d", tc.given, limit, tc.want)
		}
	}
}
