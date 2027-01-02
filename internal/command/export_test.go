package command

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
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
// the one behind a page's NavigationResult. The layout's revision is left out: it is the window's
// (Result.LayoutRevision), and a table of where tabs go has no number for it.
func PanelOf(res Result) (PanelResult, bool) {
	p, ok := res.JSON.(PanelResult)
	if res.panel != nil {
		p, ok = *res.panel, true
	}
	p.rev = 0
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

// OnRun has f called in place of command name's own Run: the test sees whether the call got as
// far as running.
func (r *Registry) OnRun(name string, f func(context.Context) (Result, error)) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if c, ok := r.cmds[name]; ok {
		c.Run = func(ctx context.Context, _ Context, _ Args) (Result, error) { return f(ctx) }
	}
}

// WatchedAsking are the commands that ask and have a --watch: WatchRequest follows their read
// without Asks, so each must be a read that refuses its readers itself.
func (r *Registry) WatchedAsking() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []string
	for name, c := range r.cmds {
		if c.Asks != nil && c.watches {
			out = append(out, name)
		}
	}
	slices.Sort(out)
	return out
}

// SetQuestionsClock is the clock q reads, for the minute after a closed question (closedQuiet).
func SetQuestionsClock(q *Questions, now func() time.Time) { q.now = now }

// RunWayBack is runWayBack: undo.run's way back over the parts of u.
func RunWayBack(ctx context.Context, r *Registry, c Context, u undo.Undo, codeOf func(error) pageapi.ErrorCode) (pageapi.UndoRan, []undo.Part, error) {
	return runWayBack(ctx, r, c, u, codeOf)
}
