package daemontest

import (
	"strings"
	"testing"
)

// A page opens the Usage page's tab, the space's one: the second call finds it open.
func TestAPageOpensUsage(t *testing.T) {
	d := Start(t, nil)
	p := openPage(t, d)
	for _, want := range []string{`{"existing":false,"focused":false}`, `{"existing":true,"focused":false}`} {
		if res, err := p.act(t, "usage.open", map[string]any{"focus": false}); err != nil || res != want {
			t.Errorf("usage.open: %q, %v, want %s", res, err, want)
		}
	}
	if layout := d.command(t, true, "layout.get", nil); strings.Count(layout, `"kind":"usage"`) != 1 {
		t.Errorf("the layout has no one Usage tab: %s", layout)
	}
}
