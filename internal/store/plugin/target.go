package plugin

import (
	"fmt"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// A target names what a UI 2 surface is to show, whatever is selected: "<scope>:<value>". The
// host makes it, for a tab of the app that the surface draws or for a link, and it is checked
// again each time it is used.
type targetScope struct {
	// parse is what value says by itself.
	parse func(value string) (pluginsdk.UiContext, error)
	// place is the instance's scope id and its whole context, for a tab of thread ("" for
	// none). It has no error: what the app does not know is left out. It is nil for a scope
	// whose value says all.
	//
	// All that place adds is in the scope id, so an instance's context never changes, and a page
	// that stays up under one instance key keeps the thread and the checkout it was told of.
	// While it is watched, the id is made again at each change of the threads and the projects.
	// When that is another one the watchers go on to the instance it names (surfaceHub.recheck).
	place func(m *Manager, value string, model pluginsdk.UiContext, thread string) (string, pluginsdk.UiContext)
	// open checks a placed context and completes it, for the tab it is opened in. It may read
	// the disk.
	open func(m *Manager, model *pluginsdk.UiContext, at tabView) error
}

// targetScopes are the scopes that take a target, by name. To give another one a target, add
// it here, in mock/pluginPages.ts and to plugin.check's arguments (surfaceRef).
var targetScopes = map[pageapi.PluginScope]targetScope{
	pluginsdk.ScopeItem:      {parse: parseItem},
	pluginsdk.ScopePR:        {parse: parsePR, place: placePR},
	pluginsdk.ScopeFile:      {parse: parseFile, place: (*Manager).placeFile, open: (*Manager).openFile},
	pluginsdk.ScopeWorktree:  {parse: parseWorktree, place: (*Manager).placeWorktree, open: openWorktree},
	pluginsdk.ScopeProject:   {parse: parseProject, open: openProject},
	pluginsdk.ScopeWorkspace: {parse: parseWorkspace, open: openWorkspace},
}

// tabThread is the thread that the page of a tab opened with uctx is told of, "" for none. A pull
// request surface that draws none of the app's views has one instance for every viewer, and that
// one is told of no thread.
func (m *Manager) tabThread(spec pluginsdk.SurfaceSpec, uctx command.Context) string {
	if spec.Scope == pluginsdk.ScopePR && spec.Provides == "" {
		return ""
	}
	t, _ := m.factEnv(uctx).thread()
	return t.ID
}

// targetKinds are the scopes of the targets a surface takes: its own, and those of the other
// scopes of the view it draws, such as a pull request's diff for a checkout's.
func targetKinds(spec pluginsdk.SurfaceSpec) []pageapi.PluginScope {
	if role, ok := hostkit.ViewRoleNamed(spec.Provides); ok && slices.Contains(role.Scopes, spec.Scope) {
		return role.Scopes
	}
	return []pageapi.PluginScope{spec.Scope}
}

// target is a surface's target, resolved with uctx: the instance's scope id and its context.
func (m *Manager) target(spec pluginsdk.SurfaceSpec, target string, uctx command.Context, at tabView) (string, pluginsdk.UiContext, error) {
	word, value, ok := strings.Cut(target, ":")
	kind := pageapi.PluginScope(word)
	if !ok || !slices.Contains(targetKinds(spec), kind) {
		return "", pluginsdk.UiContext{}, fmt.Errorf("%w: target does not match %s surface", ErrInvalidArgument, spec.Scope)
	}
	t, ok := targetScopes[kind]
	if !ok {
		return "", pluginsdk.UiContext{}, fmt.Errorf("%w: a %s surface takes no target", ErrInvalidArgument, spec.Scope)
	}
	model, err := t.parse(value)
	if err != nil {
		return "", model, err
	}
	// A file view that is for some files only is never given another: the app draws those itself.
	if kind == pluginsdk.ScopeFile && !hostkit.MatchFileGlobs(spec.Files, model.Path) {
		return "", model, fmt.Errorf("%w: %s is for %s: %s is not one of them", ErrInvalidArgument, spec.ID, strings.Join(spec.Files, ", "), filepath.Base(model.Path))
	}
	id := target
	if t.place != nil {
		id, model = t.place(m, value, model, m.tabThread(spec, uctx))
	}
	if t.open != nil {
		err = t.open(m, &model, at)
	}
	return id, model, err
}

// targetMoved reports whether a surface's target, opened with uctx, names another instance now than in: a project or a worktree was added or removed around it, or its
// thread is gone. What the instance says is then wrong.
func (m *Manager) targetMoved(in *instance, target string, uctx command.Context) bool {
	kind, value, _ := strings.Cut(target, ":")
	t := targetScopes[pageapi.PluginScope(kind)]
	if t.place == nil {
		return false
	}
	p, _ := m.Snapshot().Plugin(in.plugin)
	spec, ok := surfaceSpec(p, in.surfaceID)
	if !ok {
		return false // the plugin or the surface is gone, which is for verdict
	}
	model, err := t.parse(value)
	if err != nil {
		return false
	}
	now, _ := t.place(m, value, model, m.tabThread(spec, uctx))
	return now != in.scope
}

var itemID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

func parseItem(value string) (pluginsdk.UiContext, error) {
	if !itemID.MatchString(value) {
		return pluginsdk.UiContext{}, fmt.Errorf("%w: expected an item id of 1 to 128 letters, digits, dots, underscores or hyphens starting with a letter or digit", ErrInvalidArgument)
	}
	return pluginsdk.UiContext{Item: value}, nil
}

func parsePR(value string) (pluginsdk.UiContext, error) {
	slug, raw, found := strings.Cut(value, "#")
	repo, err := gh.NormalizeSlug(slug)
	n, parseErr := strconv.ParseInt(raw, 10, 32)
	if !found || err != nil || parseErr != nil || n < 1 || strconv.FormatInt(n, 10) != raw {
		return pluginsdk.UiContext{}, fmt.Errorf("%w: expected owner/name and a positive pull request number", ErrInvalidArgument)
	}
	return pluginsdk.UiContext{Repo: repo, Number: int32(n)}, nil
}

// prID is the scope id of a pull request, and the target that names it.
func prID(model pluginsdk.UiContext) string { return fmt.Sprintf("pr:%s#%d", model.Repo, model.Number) }

// placePR adds the tab's thread. Without one the id is the target itself.
func placePR(_ *Manager, _ string, model pluginsdk.UiContext, thread string) (string, pluginsdk.UiContext) {
	id := prID(model)
	if thread != "" {
		model.ThreadID = thread
		id = scopeID(pluginsdk.ScopePR, strings.TrimPrefix(id, "pr:"), thread)
	}
	return id, model
}

// savedKey names what an instance's page keeps on disk. It is the instance, except that a pull
// request has one set of values for all threads.
func savedKey(in *instance) string {
	if in.pctx.Repo != "" {
		return InstanceKey(in.plugin, in.surfaceID, prID(in.pctx))
	}
	return in.key
}

// maxTargetPath is the longest path in a target, in bytes (PATH_MAX has the NUL too).
const maxTargetPath = 1023

// cleanPath reports whether path is absolute and clean, as the host spells the paths in its
// targets. No page or plugin writes one.
func cleanPath(path string) bool {
	return filepath.IsAbs(path) && filepath.Clean(path) == path && path != "/" && len(path) <= maxTargetPath && !strings.ContainsRune(path, 0) && utf8.ValidString(path)
}
