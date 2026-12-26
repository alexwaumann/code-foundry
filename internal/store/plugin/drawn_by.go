package plugin

import (
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// What draws one of the app's views (hostkit.ViewRoles) is decided here for the daemon, and in
// gui/frontend/src/stores/pluginViews.ts (viewChoice) for the window, the same way: the surface
// chosen in Settings › Plugins › Default views while its plugin can draw it, else the view's
// built-in, which stands in for one that is off, failed or removed, else the original.

// DrawnBy is the kind (SurfaceKind) of the surface that draws view now, chosen being the kind
// that the settings choose for it and path the file that a File tab shows ("" for no one file):
// chosen while it can draw it (CanDraw), else the view's built-in (BuiltInOf), else "" for the
// app's original view. The window keeps a chosen plugin that starts again while its page is on
// screen, which no one in the daemon sees: here the built-in stands in for it until it runs.
// testdata/drawn_by.json holds the window and the mock to the same answers.
func (s *Snapshot) DrawnBy(view, chosen, path string) string {
	if chosen != "" && s.CanDraw(view, chosen, path) {
		return chosen
	}
	return s.BuiltInOf(view)
}

// CanDraw reports whether the surface of kind draws view when it is chosen: a surface that
// provides it, with its scope and no when clause, of a plugin that is on and runs, and for the
// file at path if its manifest names the files it is for ("" asks nothing of them).
func (s *Snapshot) CanDraw(view, kind, path string) bool {
	name, surface, ok := SurfaceOfKind(kind)
	if !ok {
		return false
	}
	p, ok := s.Plugin(name)
	if !ok || !p.Enabled || p.NeedsConsent || p.State != StateRunning {
		return false
	}
	spec, ok := surfaceSpec(p, surface)
	role, known := hostkit.ViewRoleNamed(view)
	return ok && known && spec.Provides == view && slices.Contains(role.Scopes, spec.Scope) && spec.When == "" &&
		(path == "" || hostkit.MatchFileGlobs(spec.Files, path))
}

// BuiltInOf is the kind of the surface that draws view as the app's own (builtin.go): "" for a
// view that keeps its original.
func (s *Snapshot) BuiltInOf(view string) string {
	if s == nil {
		return ""
	}
	for _, p := range s.Plugins {
		ids := make([]string, 0, len(p.BuiltIn))
		for id, kind := range p.BuiltIn {
			if kind == view {
				ids = append(ids, id)
			}
		}
		if len(ids) > 0 {
			return SurfaceKind(p.Name, slices.Min(ids))
		}
	}
	return ""
}

// SurfaceOfKind is the plugin and the surface of a kind (SurfaceKind).
func SurfaceOfKind(kind string) (plugin, surface string, ok bool) {
	rest, ok := strings.CutPrefix(kind, "plugin.")
	plugin, surface, ok2 := strings.Cut(rest, ".")
	return plugin, surface, ok && ok2 && plugin != "" && surface != ""
}
