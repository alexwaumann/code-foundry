package plugin

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A target names what a UI 2 surface is to show, whatever is selected: "<scope>:<value>". The
// host makes it, for a tab of the app that the surface draws or for a link, and it is checked
// again each time it is used.
type targetScope struct {
	// parse is what value says by itself.
	parse func(value string) (pluginsdk.UiContext, error)
	// place is the instance's scope id and its whole context, opened with uctx. It has no
	// error: what the app does not know is left out. It is nil for a scope whose value says all.
	//
	// All that place adds is in the scope id, so an instance's context never changes, and a page
	// that stays up under one instance key keeps the thread and the checkout it was told of.
	// While it is watched, the id is made again at each change of the threads and the projects.
	// When that is another one the watchers go on to the instance it names (surfaceHub.recheck).
	place func(m *Manager, value string, model pluginsdk.UiContext, uctx command.Context) (string, pluginsdk.UiContext)
	// open checks a placed context and completes it. It may read the disk.
	open func(m *Manager, model *pluginsdk.UiContext) error
}

// targetScopes are the scopes that take a target, by name. To give another one a target, add
// it here, in mock/pluginPages.ts and to plugin.surface's arguments (surfaceRef).
var targetScopes = map[string]targetScope{
	pluginsdk.ScopeItem:     {parse: parseItem},
	pluginsdk.ScopePR:       {parse: parsePR},
	pluginsdk.ScopeFile:     {parse: parseFile, place: (*Manager).placeFile, open: (*Manager).openFile},
	pluginsdk.ScopeWorktree: {parse: parseWorktree, place: (*Manager).placeWorktree, open: openWorktree},
}

// target is a surface's target, resolved with uctx: the instance's scope id and its context.
func (m *Manager) target(scope, target string, uctx command.Context) (string, pluginsdk.UiContext, error) {
	kind, value, ok := strings.Cut(target, ":")
	if !ok || scope != kind {
		return "", pluginsdk.UiContext{}, fmt.Errorf("%w: target does not match %s surface", ErrInvalidArgument, scope)
	}
	t, ok := targetScopes[kind]
	if !ok {
		return "", pluginsdk.UiContext{}, fmt.Errorf("%w: a %s surface takes no target", ErrInvalidArgument, scope)
	}
	model, err := t.parse(value)
	if err != nil {
		return "", model, err
	}
	id := target
	if model.Repo != "" {
		id = fmt.Sprintf("pr:%s#%d", model.Repo, model.Number)
	}
	if t.place != nil {
		id, model = t.place(m, value, model, uctx)
	}
	if t.open != nil {
		err = t.open(m, &model)
	}
	return id, model, err
}

// targetMoved reports whether target, opened with uctx, names another instance now than the
// one with this scope id: a project or a worktree was added or removed around it, or its
// thread is gone. What the instance says is then wrong.
func (m *Manager) targetMoved(target string, uctx command.Context, id string) bool {
	kind, value, _ := strings.Cut(target, ":")
	t := targetScopes[kind]
	if t.place == nil {
		return false
	}
	model, err := t.parse(value)
	if err != nil {
		return false
	}
	now, _ := t.place(m, value, model, uctx)
	return now != id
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

// maxTargetPath is the longest path in a target, in bytes (PATH_MAX has the NUL too).
const maxTargetPath = 1023

// cleanPath reports whether path is absolute and clean, as the host spells the paths in its
// targets. No page or plugin writes one.
func cleanPath(path string) bool {
	return filepath.IsAbs(path) && filepath.Clean(path) == path && path != "/" && len(path) <= maxTargetPath && !strings.ContainsRune(path, 0) && utf8.ValidString(path)
}
