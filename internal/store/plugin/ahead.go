package plugin

import (
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// PackageAhead is the package part of a page of the plugin's surface, which the window loads
// before the tab that shows the page exists (SurfaceRef.ahead). It has the
// surface's entry, the package's files and its session, and nothing of a page: no instance,
// binding, model, reads or context. Nothing is opened for it, so no call can be made with it:
// only a tab's own open makes a page that the daemon takes calls from.
func (m *Manager) PackageAhead(plugin, surface string) (*FrontendPage, error) {
	pkg := m.frontend(plugin)
	if pkg == nil {
		return nil, refuse.Passing("%w: %s has no running page package", ErrFailedPrecondition, plugin)
	}
	i := slices.IndexFunc(pkg.manifest.Surfaces, func(s pluginsdk.SurfaceSpec) bool { return s.ID == surface })
	if i < 0 {
		return nil, fmt.Errorf("%w: %s has no surface %q", ErrFailedPrecondition, plugin, surface)
	}
	return &FrontendPage{PackageSession: pkg.pageSession, Entry: pkg.manifest.Surfaces[i].Entry, Files: pkg.files}, nil
}
