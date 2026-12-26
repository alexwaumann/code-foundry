package plugin

import (
	"fmt"
	"path/filepath"
	"strings"

	"golang.org/x/text/unicode/norm"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A file surface draws the app's File tabs. Its target is the file's path.

func parseFile(path string) (pluginsdk.UiContext, error) {
	if !cleanPath(path) {
		return pluginsdk.UiContext{}, fmt.Errorf("%w: expected the absolute path of a file, without . or .. or a slash at its end", ErrInvalidArgument)
	}
	return pluginsdk.UiContext{Path: path}, nil
}

// placeFile adds the registered checkout that holds the file (whatever the tab was opened
// from, so a file of one project never says it is another's), the tab's thread and the home
// folder. The path in the checkout is spelled as the file's is. The home folder is the
// daemon's for its life, so the scope leaves it out.
func (m *Manager) placeFile(path string, model pluginsdk.UiContext, thread string) (string, pluginsdk.UiContext) {
	model.ThreadID, model.Home = thread, m.opts.Home
	if m.opts.Facts != nil {
		model.ProjectID, model.WorktreePath, model.PathInWorktree = m.opts.Facts.Checkout(path)
	}
	return scopeID(pluginsdk.ScopeFile, path, model.ThreadID, model.ProjectID, model.WorktreePath), model
}

// gitSpelling is file, a path in the checkout at dir, as Git lists it: the case that is on
// disk, and NFC, which Git on a Mac takes names for (core.precomposeunicode).
func gitSpelling(dir, file string) string {
	names := strings.Split(fsx.OnDiskPath(filepath.Join(dir, file)), "/")
	return norm.NFC.String(strings.Join(names[len(names)-1-strings.Count(file, "/"):], "/"))
}
