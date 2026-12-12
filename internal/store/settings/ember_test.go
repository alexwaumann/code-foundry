package settings

import (
	"strings"
	"testing"
)

func TestEmberWorkerModels(t *testing.T) {
	tests := []struct {
		raw, want, issue string
	}{
		{raw: "claude-haiku-5-5[1m]", want: "claude-haiku-5-5[1m]"},
		{raw: "claude-opus-5-5[1m], claude-sonnet-5-5[1m]", want: "claude-opus-5-5[1m], claude-sonnet-5-5[1m]"},
		{raw: "claude-opus-5-5", want: "claude-opus-5-5[1m]", issue: `unknown model "claude-opus-5-5"`},
		{raw: "claude-opus-5-5[1m],claude-opus-5-5[1m]", want: "claude-opus-5-5[1m]", issue: "listed twice"},
		{raw: " , ", want: "claude-opus-5-5[1m]", issue: "at least one"},
	}
	for _, tt := range tests {
		t.Run(tt.raw, func(t *testing.T) {
			r := resolve(map[string]string{KeyEmberWorkerModels: tt.raw}, nil)
			if got := r.settings.Ember.WorkerModels; got != tt.want {
				t.Errorf("value = %q, want %q", got, tt.want)
			}
			var issue string
			for _, is := range r.issues {
				if is.Key == KeyEmberWorkerModels {
					issue = is.Message
				}
			}
			if (tt.issue == "") != (issue == "") || !strings.Contains(issue, tt.issue) {
				t.Errorf("issue = %q, want %q", issue, tt.issue)
			}
		})
	}
	if got := SplitList(" a, ,b ,"); len(got) != 2 || got[0] != "a" || got[1] != "b" {
		t.Errorf("SplitList = %q", got)
	}
}

func TestEmberPreferences(t *testing.T) {
	for _, tt := range []struct {
		raw                     map[string]string
		autonomy, interruptions string
		issues                  int
	}{
		{nil, "balanced", "grouped", 0},
		{map[string]string{KeyEmberAutonomy: "consult", KeyEmberInterruptions: "frequent"}, "consult", "frequent", 0},
		{map[string]string{KeyEmberAutonomy: "independent", KeyEmberInterruptions: "decisions"}, "independent", "decisions", 0},
		{map[string]string{KeyEmberAutonomy: "approve", KeyEmberInterruptions: "mute"}, "balanced", "grouped", 2},
	} {
		r := resolve(tt.raw, nil)
		got := r.settings.Ember
		if got.Autonomy != tt.autonomy || got.Interruptions != tt.interruptions || len(r.issues) != tt.issues {
			t.Errorf("resolve(%v) = %+v, issues %v", tt.raw, got, r.issues)
		}
	}
}
