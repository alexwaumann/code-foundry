package settings

import (
	"testing"
	"time"
)

func TestTidyAfter(t *testing.T) {
	day := 24 * time.Hour
	tests := []struct {
		v    string
		want time.Duration
	}{
		{"off", 0}, {"", 0}, {"1d", day}, {"3d", 3 * day}, {"1w", 7 * day}, {"2w", 14 * day},
		{"1mo", 30 * day}, {"3mo", 90 * day}, {"0d", 0}, {"-1d", 0}, {"xd", 0}, {"3", 0}, {"3y", 0},
	}
	for _, tt := range tests {
		if got := TidyAfter(tt.v); got != tt.want {
			t.Errorf("TidyAfter(%q) = %v, want %v", tt.v, got, tt.want)
		}
	}
}
