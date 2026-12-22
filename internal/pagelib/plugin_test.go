package pagelib

import (
	"strings"
	"testing"
)

func TestPluginAssets(t *testing.T) {
	css := string(PluginAsset("/ui.css"))
	for _, rule := range []string{"--primary: var(--cf-accent)", "--secondary: var(--cf-control)", ".text-label", ".bg-primary", "--cf-page-canvas: transparent"} {
		if !strings.Contains(css, rule) {
			t.Errorf("plugin stylesheet lacks %s", rule)
		}
	}
	for _, path := range Paths() {
		name := strings.TrimPrefix(path, "/cf/v1")
		if path != JSXPath && path != TailwindPath && len(PluginAsset(name)) == 0 {
			t.Errorf("plugin module missing %s", name)
		}
	}
	for _, name := range []string{"/ui.css", "/view.js", "/react.js", "/ui.js", "/icons.js"} {
		if len(PluginAsset(name)) == 0 {
			t.Errorf("missing %s", name)
		}
	}
	for _, name := range []string{"/jsx.js", "/tailwind.js", "/bridge.js", "/ui-exports.json", "/chunks/../jsx.js", "/ui/index.html", "/plugin.json", "/sdk.d.ts"} {
		if PluginAsset(name) != nil {
			t.Errorf("unexpected %s", name)
		}
	}
}
