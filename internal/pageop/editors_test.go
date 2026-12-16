package pageop_test

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/desktop/desktoptest"
)

func TestEditors(t *testing.T) {
	d := deps()
	apps := desktoptest.New(d.Operations)
	apps.Apps = []desktop.EditorApp{{Name: "Zed", BundleID: "dev.zed.Zed", Path: "/Applications/Zed.app"}}
	apps.Icons = map[string][]byte{"dev.zed.Zed": []byte("png")}
	d.Desktop = apps
	m := manager(t, d)
	for _, tc := range []struct{ op, args, want string }{
		{"editor.list", `{}`, `{"editors":[{"name":"Zed","bundleId":"dev.zed.Zed","path":"/Applications/Zed.app"}]}`},
		{"editor.icon", `{"bundleId":"dev.zed.Zed"}`, `{"mime":"image/png","contents":"cG5n"}`},
		{"editor.icon", `{"bundleId":"com.example.none"}`, `not-found: no icon for "com.example.none": it is not an editor that the app found, or its icon cannot be read`},
	} {
		if got := told(m.ReadArtifactResource(t.Context(), tc.op, tc.args)); got != tc.want {
			t.Errorf("%s %s: %s, want %s", tc.op, tc.args, got, tc.want)
		}
	}
}
