package hostkit

import (
	"reflect"
	"testing"
)

func TestViewRoles(t *testing.T) {
	names, settings := map[string]bool{}, map[string]bool{}
	for _, r := range ViewRoles() {
		if r.Name == "" || len(r.Scopes) == 0 || r.Setting == "" || r.Title == "" || r.Description == "" || names[r.Name] || settings[r.Setting] {
			t.Errorf("incomplete or declared twice: %+v", r)
		}
		names[r.Name], settings[r.Setting] = true, true
		if got, ok := ViewRoleNamed(r.Name); !ok || !reflect.DeepEqual(got, r) {
			t.Errorf("ViewRoleNamed(%q) = %+v, %v", r.Name, got, ok)
		}
	}
	if _, ok := ViewRoleNamed(""); ok {
		t.Error("a surface that provides nothing has a role")
	}
}

func TestAssetPath(t *testing.T) {
	if !AssetPath("ui/views/index.html") {
		t.Error("refused ui/views/index.html")
	}
	for _, p := range []string{"./ui/index.html", "/ui/index.html", "ui//app.js", "ui/../plugin.json", "ui/.env", "ui/%2Fh", "ui/foo#bar", "ui/a?b", "ui/a\\b", "app.js"} {
		if AssetPath(p) {
			t.Errorf("accepted %q", p)
		}
	}
}
