package ui

import (
	"encoding/json"
	"testing"
)

// A button and a menu item say yes to their command in the view's JSON, and to nothing else.
func TestWithYes(t *testing.T) {
	merge := CommandButton("merge", "Merge now", "pr.merge", map[string]string{"number": "7"})
	for name, tt := range map[string]struct {
		got  any
		want string
	}{
		"a button":               {merge.WithYes().Action, `{"command":{"name":"pr.merge","args":{"number":"7"},"yes":true}}`},
		"the one it was made of": {merge.Action, `{"command":{"name":"pr.merge","args":{"number":"7"}}}`},
		"a menu item":            {CommandItem("stop", "Stop", "thread.archive", nil).WithYes().Action, `{"command":{"name":"thread.archive","yes":true}}`},
		"an event":               {EventButton("go", "Go", "go").WithYes().Action, `{"event":"go"}`},
		"a button with a menu":   {merge.WithMenu(NewMenu()).WithYes().Action, `null`},
	} {
		if got, err := json.Marshal(tt.got); err != nil || string(got) != tt.want {
			t.Errorf("%s: %s %v, want %s", name, got, err, tt.want)
		}
	}
}
