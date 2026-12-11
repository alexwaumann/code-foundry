package model

import (
	"slices"
	"testing"
)

func TestEfforts(t *testing.T) {
	if got, want := EffortValues(), []string{"low", "medium", "high", "xhigh"}; !slices.Equal(got, want) {
		t.Fatalf("EffortValues() = %v, want %v", got, want)
	}
	if got, want := EffortLabels(EffortValues()), []string{"Low", "Medium", "High", "Extra High"}; !slices.Equal(got, want) {
		t.Fatalf("EffortLabels = %v, want %v", got, want)
	}
}

func TestCurrentEffort(t *testing.T) {
	tests := []struct {
		value, want, label string
		known              bool
	}{
		// Retired: its replacement.
		{value: "max", want: "xhigh", label: "max"},
		// Offered: itself.
		{value: "low", want: "low", label: "Low", known: true},
		{value: "medium", want: "medium", label: "Medium", known: true},
		{value: "high", want: "high", label: "High", known: true},
		{value: "xhigh", want: "xhigh", label: "Extra High", known: true},
		// Anything else is left as it is: unset (Claude's default), an unknown level.
		{value: "", want: "", label: ""},
		{value: "huge", want: "huge", label: "huge"},
		{value: "Max", want: "Max", label: "Max"},
	}
	for _, tt := range tests {
		t.Run(tt.value, func(t *testing.T) {
			if got := CurrentEffort(tt.value); got != tt.want {
				t.Errorf("CurrentEffort(%q) = %q, want %q", tt.value, got, tt.want)
			}
			if got := EffortLabel(tt.value); got != tt.label {
				t.Errorf("EffortLabel(%q) = %q, want %q", tt.value, got, tt.label)
			}
			if got := KnownEffort(tt.value); got != tt.known {
				t.Errorf("KnownEffort(%q) = %v, want %v", tt.value, got, tt.known)
			}
		})
	}
}

func TestRetiredEfforts(t *testing.T) {
	for old, repl := range RetiredEfforts() {
		if KnownEffort(old) {
			t.Errorf("retired %q is still offered", old)
		}
		if !KnownEffort(repl) {
			t.Errorf("retired %q is replaced by %q, which is not offered", old, repl)
		}
	}
	RetiredEfforts()["max"] = "x"
	if got := CurrentEffort("max"); got != "xhigh" {
		t.Errorf("CurrentEffort after editing RetiredEfforts' copy = %q", got)
	}
}
