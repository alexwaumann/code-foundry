package pageop_test

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/desktop/desktoptest"
)

func TestFileApps(t *testing.T) {
	d := deps()
	apps := desktoptest.New(d.Operations)
	apps.Apps = []desktop.EditorApp{{Name: "Zed", BundleID: "dev.zed.Zed", Path: "/Applications/Zed.app"}}
	apps.Icons = map[string][]byte{"dev.zed.Zed": []byte("png")}
	d.Desktop = apps
	m := manager(t, d)
	want := `{"items":[{"name":"Zed","bundleId":"dev.zed.Zed","path":"/Applications/Zed.app","icon":{"mime":"image/png","contents":"cG5n"}},` +
		`{"name":"Finder","bundleId":"com.apple.finder","path":"/System/Library/CoreServices/Finder.app"}]}`
	if got := told(m.ReadArtifactResource(t.Context(), "file.apps", `{}`)); got != want {
		t.Errorf("file.apps: %s, want %s", got, want)
	}
}
