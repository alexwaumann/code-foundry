package pagelib

import (
	"strings"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/theme"
)

// The page view draws the theme's surface behind the document (pageview_darwin.m), so html
// has no background and a body's own fills the view (internal/preview/paint.go).
const pluginCanvas = ":where(html) {\n  --cf-page-canvas: transparent;\n}\n"

var pluginCSS = sync.OnceValue(func() []byte {
	return append([]byte(theme.FrameBaseCSS()+pluginCanvas), files[UICSSPath].body...)
})

// PluginAsset is the static subset of the page library available to plugin
// documents at cf-sdk://v1/. No pages listener, grant, bridge or filesystem.
// Returned bytes belong to the embedded bundle and must not be modified.
func PluginAsset(name string) []byte {
	p := strings.TrimSuffix(Prefix, "/") + name
	if p == UICSSPath {
		return pluginCSS()
	}
	if p == Prefix+"view.js" || strings.HasPrefix(p, Prefix+"chunks/") || strings.HasPrefix(p, Prefix+"fonts/") {
		return files[p].body
	}
	for _, entry := range ImportMap {
		if entry.Path == p {
			return files[p].body
		}
	}
	return nil
}

// PluginTypes returns editor support for plugin new. These build-time files
// live outside ui/ and are never served by the view.
func PluginTypes() (declarations, dependencies []byte, err error) {
	declarations, err = dist.ReadFile("dist/sdk.d.ts")
	if err != nil {
		return nil, nil, err
	}
	dependencies, err = dist.ReadFile("dist/sdk-package.json")
	return
}
