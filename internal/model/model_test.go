package model

import (
	"slices"
	"strings"
	"testing"
)

func TestLabel(t *testing.T) {
	tests := []struct {
		value, want string
	}{
		{"claude-opus-5-5[1m]", "Opus 5.5"},
		{"claude-sonnet-5-5[1m]", "Sonnet 5.5"},
		{"claude-haiku-5-5[1m]", "Haiku 5.5"},
		// Retired models, retired aliases and unsuffixed ids are not listed.
		{"claude-opus-4-8[1m]", "claude-opus-4-8[1m]"},
		{"claude-sonnet-5[1m]", "claude-sonnet-5[1m]"},
		{"claude-4.5-haiku[1m]", "claude-4.5-haiku[1m]"},
		{"opus", "opus"},
		{"claude-opus-4-8", "claude-opus-4-8"},
		{"", ""},
	}
	for _, tt := range tests {
		t.Run(tt.value, func(t *testing.T) {
			if got := Label(tt.value); got != tt.want {
				t.Errorf("Label(%q) = %q, want %q", tt.value, got, tt.want)
			}
			if got, want := Known(tt.value), tt.want != tt.value; got != want {
				t.Errorf("Known(%q) = %v, want %v", tt.value, got, want)
			}
		})
	}
}

func TestRegistry(t *testing.T) {
	want := []string{"claude-opus-5-5[1m]", "claude-sonnet-5-5[1m]", "claude-haiku-5-5[1m]"}
	if got := Values(); !slices.Equal(got, want) {
		t.Fatalf("Values() = %v, want %v", got, want)
	}
	if len(Labels()) != len(Values()) {
		t.Fatalf("Labels not parallel to Values")
	}
	for _, v := range append([]string{Default, UtilityDefault, EmberDefault}, strings.Split(EmberWorkersDefault, ",")...) {
		if !Known(v) {
			t.Errorf("default %q is not in the registry", v)
		}
	}
	seen := map[string]bool{}
	for _, m := range registry {
		if seen[m.Value] {
			t.Errorf("duplicate value %q", m.Value)
		}
		seen[m.Value] = true
		if m.Label == "" || strings.TrimSpace(m.Value) != m.Value || strings.HasPrefix(m.Value, "-") {
			t.Errorf("bad entry %+v", m)
		}
	}
}

func TestContextWindow(t *testing.T) {
	tests := []struct {
		value string
		want  int64
	}{
		{"claude-opus-5-5[1m]", 1_000_000},
		{"claude-sonnet-5-5[1m]", 1_000_000},
		{"claude-haiku-5-5[1m]", 1_000_000},
		// Not listed (retired included): unknown.
		{"claude-4.5-haiku[1m]", 0},
		{"opus", 0},
		{"", 0},
	}
	for _, tt := range tests {
		if got := ContextWindow(tt.value); got != tt.want {
			t.Errorf("ContextWindow(%q) = %d, want %d", tt.value, got, tt.want)
		}
	}
	for _, m := range registry {
		if m.ContextWindow <= 0 {
			t.Errorf("%s has no context window", m.Value)
		}
	}
}

func TestCurrent(t *testing.T) {
	tests := []struct {
		value, want string
	}{
		// Retired: the family's listed model, Haiku 4.5's being Sonnet 5.5.
		{"claude-opus-4-8[1m]", "claude-opus-5-5[1m]"},
		{"claude-opus-4-7[1m]", "claude-opus-5-5[1m]"},
		{"claude-sonnet-5[1m]", "claude-sonnet-5-5[1m]"},
		{"claude-sonnet-4-6[1m]", "claude-sonnet-5-5[1m]"},
		{"claude-4.5-haiku[1m]", "claude-sonnet-5-5[1m]"},
		// Listed: itself.
		{"claude-opus-5-5[1m]", "claude-opus-5-5[1m]"},
		{"claude-sonnet-5-5[1m]", "claude-sonnet-5-5[1m]"},
		{"claude-haiku-5-5[1m]", "claude-haiku-5-5[1m]"},
		// Anything else is left as it is: unset, an alias, an id without the suffix.
		{"", ""},
		{"opus", "opus"},
		{"claude-opus-4-8", "claude-opus-4-8"},
	}
	for _, tt := range tests {
		t.Run(tt.value, func(t *testing.T) {
			if got := Current(tt.value); got != tt.want {
				t.Errorf("Current(%q) = %q, want %q", tt.value, got, tt.want)
			}
		})
	}
}

func TestRetired(t *testing.T) {
	for old, repl := range Retired() {
		if Known(old) {
			t.Errorf("retired %q is still listed", old)
		}
		if !Known(repl) {
			t.Errorf("retired %q is replaced by %q, which is not listed", old, repl)
		}
	}
	// A copy: changing it does not change Current.
	Retired()["claude-opus-4-8[1m]"] = "x"
	if got := Current("claude-opus-4-8[1m]"); got != "claude-opus-5-5[1m]" {
		t.Errorf("Current after editing Retired's copy = %q", got)
	}
}
