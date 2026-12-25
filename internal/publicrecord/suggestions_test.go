package publicrecord_test

import (
	"encoding/json"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// Claude's permission suggestions as records; whatever a record cannot say all of is other.
func TestSuggestions(t *testing.T) {
	for _, tt := range []struct{ name, raw, want string }{
		{"none", ``, `[]`},
		{"a rule for the session",
			`[{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"git push:*"}],"behavior":"allow","destination":"session"}]`,
			`[{"kind":"add-rules","rules":[{"tool":"Bash","content":"git push:*"}],"behavior":"allow","directories":[],"destination":"session"}]`},
		{"a rule for every call", `[{"type":"removeRules","rules":[{"toolName":"Edit"}],"behavior":"deny"}]`,
			`[{"kind":"remove-rules","rules":[{"tool":"Edit"}],"behavior":"deny","directories":[]}]`},
		{"a mode and a folder", `[{"type":"setMode","mode":"acceptEdits","destination":"session"},{"type":"addDirectories","directories":["/tmp/x"],"destination":"localSettings"}]`,
			`[{"kind":"set-mode","rules":[],"mode":"accept-edits","directories":[],"destination":"session"},{"kind":"add-directories","rules":[],"directories":["/tmp/x"],"destination":"local-settings"}]`},
		{"an unknown type", `[{"type":"addHooks"}]`, `[{"kind":"other","rules":[],"directories":[]}]`},
		{"an unknown mode", `[{"type":"setMode","mode":"yolo"}]`, `[{"kind":"other","rules":[],"directories":[]}]`},
		{"an unknown destination", `[{"type":"setMode","mode":"plan","destination":"cloud"}]`, `[{"kind":"other","rules":[],"directories":[]}]`},
		{"an unknown behavior", `[{"type":"addRules","rules":[{"toolName":"Bash"}],"behavior":"maybe"}]`, `[{"kind":"other","rules":[],"directories":[]}]`},
		{"a rule without a tool", `[{"type":"addRules","rules":[{"ruleContent":"x"}],"behavior":"allow"}]`, `[{"kind":"other","rules":[],"directories":[]}]`},
		{"no rules", `[{"type":"addRules","rules":[],"behavior":"allow"}]`, `[{"kind":"other","rules":[],"directories":[]}]`},
		{"no folder", `[{"type":"addDirectories","directories":[""]}]`, `[{"kind":"other","rules":[],"directories":[]}]`},
		{"not a list", `{"type":"setMode"}`, `[{"kind":"other","rules":[],"directories":[]}]`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := json.Marshal(publicrecord.Suggestions(tt.raw))
			if err != nil {
				t.Fatal(err)
			}
			if string(got) != tt.want {
				t.Errorf("got  %s\nwant %s", got, tt.want)
			}
		})
	}
}
