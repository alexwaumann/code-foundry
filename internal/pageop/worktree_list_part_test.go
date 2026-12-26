package pageop

import (
	"strings"
	"testing"
)

// Only who selects what holds a checkout is woken by threads and terminals, and an operation's
// output only who selects it.
func TestWorktreeListParts(t *testing.T) {
	for fields, want := range map[string]string{
		"items.path":                     "s",
		"items.cleanup":                  "sh",
		"items.cleanup.heldBy":           "h",
		"items.cleanup.removable":        "s",
		"items.path items.operations":    "sow",
		"items.operations.title":         "o",
		"items":                          "",
		"items.cleanup items.operations": "",
	} {
		if got := (worktreeList{}).Part(strings.Fields(fields)); got != want {
			t.Errorf("%s: part %q, want %q", fields, got, want)
		}
	}
}
