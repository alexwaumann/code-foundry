package pageop_test

import (
	"fmt"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// goes asks where a trusted file's navigation leads.
func goes(t *testing.T, m *plugin.Manager, name, args string) (plugin.ActionResult, error) {
	t.Helper()
	a, err := m.PageAct(name, args, "a file", "", plugin.Upfront{})
	if err != nil {
		return plugin.ActionResult{}, err
	}
	return a.Run(t.Context())
}

const onPR = `{"repo":"Owner/Repo","number":7`

// refuses is a navigation that leads nowhere, since its arguments are not valid.
func refuses(t *testing.T, m *plugin.Manager, name, args string) {
	t.Helper()
	if _, err := goes(t, m, name, args); plugin.ReadErrorCode(err) != pageapi.Invalid {
		t.Errorf("%s %s: %v, want invalid", name, args, err)
	}
}

func TestPullRequestTabArgs(t *testing.T) {
	m := manager(t, deps())
	for _, args := range []string{onPR + `,"url":"https://example.org"}`, `{"repo":"owner/repo","number":0}`, `{"repo":"owner/repo"}`, `{"repo":"a/..","number":7}`} {
		refuses(t, m, "pr.open", args)
	}
	for _, path := range []string{"../x", "/x", "a//b", "."} {
		refuses(t, m, "diff.open", fmt.Sprintf(`%s,"path":[%q]}`, onPR, path))
	}
	for _, mark := range []string{`"line":3`, `"path":["a"],"line":-1`, `"path":["a"],"line":3,"endLine":2`, `"path":["a"],"side":"base"`,
		`"path":["a"],"line":3,"side":"left"`, `"commit":"HEAD"`} {
		refuses(t, m, "diff.open", onPR+","+mark+"}")
	}
}
