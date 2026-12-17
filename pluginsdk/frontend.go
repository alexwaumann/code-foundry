package pluginsdk

import (
	"regexp"
	"slices"
	"strings"
)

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
