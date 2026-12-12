package pluginsdk

import (
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"
)

// FrontendOnly reports whether the manifest declares packaged pages in place
// of an executable. Use it on a validated manifest.
func (m Manifest) FrontendOnly() bool {
	return len(m.Exec) == 0 && len(m.Surfaces) > 0 && m.Surfaces[0].Entry != ""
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
	p := m.Permissions
	p.Events, p.Commands = nil, nil
	if !p.Empty() {
		bad("permissions", "frontend-only plugins can only request events and linked tab commands")
	}
	for i, cmd := range m.Permissions.Commands {
		if cmd != "terminal.new" && cmd != "thread.open" {
			bad(fmt.Sprintf("permissions.commands[%d]", i), "frontend-only plugins can request thread.open and terminal.new")
		}
	}
	for i, s := range m.Surfaces {
		f := fmt.Sprintf("surfaces[%d]", i)
		if !FrontendPath(s.Entry) || path.Ext(s.Entry) != ".html" {
			bad(f+".entry", "expected a package path such as ui/index.html")
		}
		if slices.Contains(s.Placement, PlacementSettings) {
			bad(f+".placement", "a frontend page needs a panel")
		}
	}
}
