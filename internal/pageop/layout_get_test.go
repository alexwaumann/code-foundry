package pageop_test

import (
	"testing"
	"testing/synctest"

	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
)

// A page follows the layout as its command gives it: a space by its name, and each commit of
// the store, which a page of any thread reads alike.
func TestLayoutIsFollowed(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		spaces := layouttest.New(d.Bus)
		d.Commands = command.NewRegistry()
		if err := command.RegisterLayout(d.Commands, command.LayoutDeps{Layout: spaces}); err != nil {
			t.Fatal(err)
		}
		f := follow(t, d, map[string]string{"layout.get": `{}`, "layout.get#main": `{"space":"Main"}`, "layout.get#none": `{"space":"Nope"}`})
		f.want("at first", map[string][]string{
			"layout.get":      {`"currentSpaceId":"sp-main"`, `"name":"Main"`},
			"layout.get#main": {`"id":"sp-main"`},
			"layout.get#none": {"not-found: "},
		})
		if _, err := spaces.Apply(t.Context(), &core.NewSpace{Name: "Two"}, layout.ApplyOptions{}); err != nil {
			t.Fatal(err)
		}
		// A space that did not change is at a new revision all the same.
		f.want("a new space", map[string][]string{"layout.get": {`"name":"Two"`}, "layout.get#main": {`"revision":1`}})
		if _, err := spaces.Apply(t.Context(), &core.RenameSpace{Space: "sp-main", Name: "First"}, layout.ApplyOptions{}); err != nil {
			t.Fatal(err)
		}
		f.want("a renamed space", map[string][]string{"layout.get": {`"name":"First"`}, "layout.get#main": {"not-found: "}})
	})
}
