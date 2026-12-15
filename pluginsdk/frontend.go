package pluginsdk

import (
	"path"
	"regexp"
	"slices"
	"strings"
)

// LegacyUI reports whether the plugin needs migration before the legacy
// layout renderer is retired. A command-only executable has no UI to migrate.
func (m Manifest) LegacyUI() bool {
	return len(m.Surfaces) != 0 && m.UIVersion < UIVersion
}

// FrontendOnly reports whether the manifest declares packaged pages in place
// of an executable. Use it on a validated manifest.
func (m Manifest) FrontendOnly() bool {
	return len(m.Exec) == 0 && len(m.Surfaces) > 0 && m.Surfaces[0].Entry != ""
}

// HasFrontend reports whether any surface uses the package's public ui/ tree.
func (m Manifest) HasFrontend() bool {
	return slices.ContainsFunc(m.Surfaces, func(s SurfaceSpec) bool { return s.Entry != "" })
}

var frontendPart = regexp.MustCompile(`^[A-Za-z0-9_@-][A-Za-z0-9_@.-]*$`)

// FrontendPath names a public asset. Use the same spelling on disk, in the
// manifest and in the document. No URL escapes, dot components or hidden files.
func FrontendPath(name string) bool {
	if !strings.HasPrefix(name, "ui/") || len(name) > 512 {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if !frontendPart.MatchString(part) {
			return false
		}
	}
	return true
}

func (m Manifest) validateFrontend(bad func(string, string, ...any)) {
	if len(m.Commands) > 0 || len(m.Wakes) > 0 {
		bad("exec", "commands and wakes need an executable")
	}
}

func (s SurfaceSpec) validateEntry(f string, bad func(string, string, ...any)) {
	if !FrontendPath(s.Entry) || path.Ext(s.Entry) != ".html" {
		bad(f+".entry", "expected a package path such as ui/index.html")
	}
	if slices.Contains(s.Placement, PlacementSettings) {
		bad(f+".placement", "a frontend page needs a panel")
	}
}
