package thread

import (
	"errors"
	"strings"
	"testing"
)

// TestCleanNameCountsCharacters: the name limit is 200 characters, not bytes, so a name in a
// script of three-byte characters is as long as an ASCII one may be.
func TestCleanNameCountsCharacters(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		in      string
		want    string
		wantErr string
	}{
		{name: "200 ASCII characters", in: strings.Repeat("a", 200), want: strings.Repeat("a", 200)},
		{name: "200 three-byte characters", in: strings.Repeat("名", 200), want: strings.Repeat("名", 200)},
		{name: "trimmed before counting", in: "  " + strings.Repeat("名", 200) + "  ", want: strings.Repeat("名", 200)},
		{name: "201 ASCII characters", in: strings.Repeat("a", 201), wantErr: "name must be one line of at most 200 characters"},
		{name: "201 three-byte characters", in: strings.Repeat("名", 201), wantErr: "name must be one line of at most 200 characters"},
		{name: "a newline", in: "two\nlines", wantErr: "name must be one line of at most 200 characters"},
		{name: "empty", in: "  ", wantErr: "name is empty"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := cleanName(tt.in, false)
			if tt.wantErr != "" {
				if err == nil || !errors.Is(err, ErrInvalidArgument) || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("cleanName(%q) error = %v, want %q", tt.in, err, tt.wantErr)
				}
				return
			}
			if err != nil || got != tt.want {
				t.Fatalf("cleanName(%q) = %q, %v; want %q", tt.in, got, err, tt.want)
			}
		})
	}
}
