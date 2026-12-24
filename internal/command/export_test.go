package command

import "testing"

// PanelRule is how placement chose p's pane, which --json leaves out.
func PanelRule(p PanelResult) string { return p.rule }

// PanelWithRule is p with its placement rule.
func PanelWithRule(p PanelResult, rule string) PanelResult {
	p.rule = rule
	return p
}

// RenameForTest has the tables of old names know these as well until the test ends.
func RenameForTest(t *testing.T, to, why map[string]string) {
	t.Helper()
	for table, more := range map[*map[string]string]map[string]string{&renamed: to, &gone: why} {
		before := *table
		merged := map[string]string{}
		for _, m := range []map[string]string{before, more} {
			for k, v := range m {
				merged[k] = v
			}
		}
		*table = merged
		t.Cleanup(func() { *table = before })
	}
}
