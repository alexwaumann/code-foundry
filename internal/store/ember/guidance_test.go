package ember

import (
	"strings"
	"testing"
)

func TestGuidance(t *testing.T) {
	for _, tt := range []struct{ autonomy, interruptions, decide, update string }{
		{"consult", "frequent", "pause before committing", "each meaningful milestone"},
		{"balanced", "grouped", "established patterns", "Group related finishes"},
		{"independent", "decisions", "without a precedent", "one final summary"},
		{"consult", "decisions", "pause before committing", "one final summary"},
		{"unknown", "untrusted text", "established patterns", "Group related finishes"},
	} {
		t.Run(tt.autonomy+"/"+tt.interruptions, func(t *testing.T) {
			got := renderGuidance(Config{Autonomy: tt.autonomy, Interruptions: tt.interruptions})
			for _, want := range []string{tt.decide, tt.update, "never grant permission", "destructive actions", "budget stops", "silence", "private memory"} {
				if !strings.Contains(got, want) {
					t.Errorf("missing %q in %q", want, got)
				}
			}
			if strings.Contains(got, "untrusted text") {
				t.Error("a raw setting reached the prompt")
			}
		})
	}
}

func TestChangingGuidanceKeepsResidentAndPermissions(t *testing.T) {
	e := newEnv(t)
	e.set(on)
	initial := e.resident()
	before := e.s.Guidance()
	e.set(func(c *Config) { c.Autonomy, c.Interruptions = "independent", "frequent" })
	if got := e.s.Guidance(); got == before || !strings.Contains(got, "each meaningful milestone") {
		t.Fatalf("guidance after settings change = %q", got)
	}
	if now := e.resident(); initial.ID != now.ID || initial.Epoch != now.Epoch || initial.PermissionMode != now.PermissionMode || initial.SeedPrefix != now.SeedPrefix {
		t.Errorf("changing guidance disrupted the resident: %+v", now)
	}
}
