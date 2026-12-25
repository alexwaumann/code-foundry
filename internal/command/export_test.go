package command

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// EarlierCall is earlierCall: a call of an earlier version as this one names it.
func EarlierCall(c request.Call) request.Call { return earlierCall(c) }

// RegisterRead registers the command that RegisterReads makes of the read called name, alone.
func RegisterRead(r *Registry, name string) error {
	op, err := pageapi.Resource(name, false)
	if err != nil {
		return err
	}
	c, err := r.readCommand(op)
	if err != nil {
		return err
	}
	return r.Register(c)
}

// PanelRule is how placement chose p's pane, which --json leaves out.
func PanelRule(p PanelResult) string { return p.rule }

// PanelWithRule is p with its placement rule.
func PanelWithRule(p PanelResult, rule string) PanelResult {
	p.rule = rule
	return p
}

// PanelOf is where the command that gave res placed its tab: the PanelResult its --json is, or
// the one behind a page's NavigationResult.
func PanelOf(res Result) (PanelResult, bool) {
	if res.panel != nil {
		return *res.panel, true
	}
	p, ok := res.JSON.(PanelResult)
	return p, ok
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
