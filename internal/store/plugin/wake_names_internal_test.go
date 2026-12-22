package plugin

import "testing"

func TestParseWakeTarget(t *testing.T) {
	for _, tt := range []struct {
		in, plugin, source string
		ok                 bool
	}{
		{"hello/tick", "hello", "tick", true},
		{"1password/item-changed", "", "", false},
		{"hello", "", "", false},
		{"hello/", "", "", false},
		{"/tick", "", "", false},
		{"Hello/tick", "", "", false},
		{"hello/ti.ck", "", "", false},
		{"hello/tick/x", "", "", false},
	} {
		p, s, err := parseWakeTarget(tt.in)
		if (err == nil) != tt.ok || p != tt.plugin || s != tt.source {
			t.Errorf("parseWakeTarget(%q) = %q, %q, %v", tt.in, p, s, err)
		}
	}
}

func TestFormatWakeArgs(t *testing.T) {
	if got := formatWakeArgs(map[string]string{"pr": "a/b#1", "every": "2s"}); got != "every=2s pr=a/b#1" {
		t.Errorf("formatWakeArgs = %q", got)
	}
	if got := formatWakeArgs(nil); got != "" {
		t.Errorf("formatWakeArgs(nil) = %q", got)
	}
}
