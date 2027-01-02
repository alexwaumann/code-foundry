package plugin

import (
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// BuiltIn is the bundled package and its surface that draw a kind of view (hostkit.ViewRoles)
// when the user chose no replacement, or the chosen one cannot draw it (docs/PLUGIN-VIEWS.md,
// section 5). Its package is always on, needs no consent and cannot be turned off or removed;
// a copy of it is an ordinary plugin.
type BuiltIn struct {
	Package, Surface string
}

// builtIns is the one map of the built-in views, by kind. Only it makes a package built-in,
// never a manifest, so that no other package can claim to be one.
var builtIns = map[string]BuiltIn{
	"prs":  {Package: "pull-requests", Surface: "queue"},
	"pr":   {Package: "pull-requests", Surface: "detail"},
	"file": {Package: "file-viewer", Surface: "file"},
	"diff": {Package: "diff-viewer", Surface: "diff"},
	// The Projects tab's three pages, one package: a page moves from one to the next as it would
	// within one role (hostkit.ViewRole.Family).
	"projects":  {Package: "projects", Surface: "page"},
	"project":   {Package: "projects", Surface: "project"},
	"workspace": {Package: "projects", Surface: "workspace"},
}

// BuiltIns are the app's built-in views, by kind: Options.BuiltIns unless a test sets its own.
func BuiltIns() map[string]BuiltIn { return maps.Clone(builtIns) }

// CheckBuiltIns says what is wrong with the built-ins views in the catalog root (the app's
// Bundled): each kind is a view a surface can draw, and its package is a bundled one that runs
// no programs, with a surface that provides the kind.
func CheckBuiltIns(root fs.FS, views map[string]BuiltIn) error {
	var errs []error
	for _, kind := range slices.Sorted(maps.Keys(views)) {
		if err := checkBuiltIn(root, kind, views[kind]); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func checkBuiltIn(root fs.FS, kind string, v BuiltIn) error {
	role, ok := hostkit.ViewRoleNamed(kind)
	if !ok {
		return fmt.Errorf("built-in %s: no view is called %q (hostkit.ViewRoles)", v.Package, kind)
	}
	if root == nil {
		return fmt.Errorf("built-in %s of %q: the app has no bundled packages", v.Package, kind)
	}
	// readBundle refuses a package with an executable: a built-in runs nothing.
	b, err := readBundle(root, v.Package)
	if err != nil {
		return fmt.Errorf("built-in %s of %q: %w", v.Package, kind, err)
	}
	i := slices.IndexFunc(b.manifest.Surfaces, func(s pluginsdk.SurfaceSpec) bool { return s.ID == v.Surface })
	if i < 0 {
		return fmt.Errorf("built-in %s of %q: it has no surface %q", v.Package, kind, v.Surface)
	}
	s := b.manifest.Surfaces[i]
	if s.Provides != kind || !slices.Contains(role.Scopes, s.Scope) || s.When != "" {
		return fmt.Errorf("built-in %s of %q: its surface %q has to provide %q, with the scope %s and no when", v.Package, kind, v.Surface, kind, scopeWords(role.Scopes))
	}
	// The built-in draws the files that the chosen plugin is not for, so it has to draw them all.
	if s.Files != nil {
		return fmt.Errorf("built-in %s of %q: its surface %q has to draw every file, without files", v.Package, kind, v.Surface)
	}
	// The built-in draws what the chosen plugin does not, so it has to draw the galleries too.
	if kind == hostkit.ViewFile && !s.Gallery {
		return fmt.Errorf("built-in %s of %q: its surface %q has to draw the Gallery tabs too, with gallery", v.Package, kind, v.Surface)
	}
	return nil
}

// builtInPackages are the packages of the valid entries of views, each with the kind that each of
// its surfaces draws. An entry that is not valid is left out, and said in the log: the kind's tabs
// then have the app's card (DefaultView's LeftOut).
func (m *Manager) builtInPackages(views map[string]BuiltIn) map[string]map[string]string {
	out := map[string]map[string]string{}
	for _, kind := range slices.Sorted(maps.Keys(views)) {
		v := views[kind]
		if err := checkBuiltIn(m.opts.Bundled, kind, v); err != nil {
			m.log.Error("plugin: a built-in view is left out", "err", err)
			continue
		}
		if out[v.Package] == nil {
			out[v.Package] = map[string]string{}
		}
		out[v.Package][v.Surface] = kind
	}
	return out
}

// isBuiltIn says whether name is the package of a built-in view. Fixed for the daemon's life.
func (m *Manager) isBuiltIn(name string) bool {
	_, ok := m.builtIn[name]
	return ok
}

// refuseBuiltIn is what the commands that would turn off or remove name say of a built-in.
func (m *Manager) refuseBuiltIn(name, doing string) error {
	if !m.isBuiltIn(name) {
		return nil
	}
	return fmt.Errorf("%w: %s comes with Code Foundry and draws one of its views, so it cannot be %s. To change it, copy it (Create editable copy in Settings › Plugins, or plugin new <name> --from %s) and choose the copy in Settings › Plugins › Default views", ErrFailedPrecondition, name, doing, name)
}

// scopeWords is "a" or "a or b".
func scopeWords(scopes []pageapi.PluginScope) string {
	words := make([]string, len(scopes))
	for i, s := range scopes {
		words[i] = strconv.Quote(string(s))
	}
	return strings.Join(words, " or ")
}
