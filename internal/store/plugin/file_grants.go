package plugin

import (
	"errors"
	"fmt"
	"maps"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// FileGrants are the files that pages may not read and that the user showed to the view of one
// File tab (internal/store/filegrant): its page reads that file, and the page of no other tab.
type FileGrants interface {
	// Grant is what the page of the surface kind (SurfaceKind) in the layout tab called tab may
	// read of the file at path beside what pages may: nil for nothing.
	Grant(tab, kind, path string) fsx.Grant
	// ShowablePlace reports whether a file at path would be one that the user may show to a
	// view of a File tab, though pages may not read it, whatever is there now.
	ShowablePlace(path string) bool
	// Watch says that the window shows a view of the File tab called tab, until stop: what was
	// shown there is looked at while it is on screen (ReattachTab).
	Watch(tab string) (stop func())
}

// ErrNotShown refuses a view of a File tab whose file pages may not read and the user has not
// shown in that tab: the window shows the Show button in its place (internal/command file.show).
// It goes by where the file is, so that a file that is not there yet gets the button too, which
// shows it once it is.
var ErrNotShown = fmt.Errorf("%w: %w", ErrFailedPrecondition, errors.New("this file is shown to a plugin's view only when the user asks for it in its tab"))

// ErrNeverShown refuses a view of a File tab whose file pages may not read and the user may not
// show to one either: the window says that it does not show the file, with nothing to retry.
var ErrNeverShown = fmt.Errorf("%w: %w", ErrFailedPrecondition, errors.New("pages may not read this file"))

// tabView is the layout tab that a surface is opened for, and its kind (SurfaceKind): a File
// tab's, for the file that the user showed there (FileGrants).
type tabView struct{ tab, kind string }

// openFile checks a file surface's file: one that pages may not read opens only in the tab that
// the user showed it in.
func (m *Manager) openFile(model *pluginsdk.UiContext, at tabView) error {
	if m.opts.FileRefused != nil && m.opts.FileRefused(model.Path) {
		g := m.opts.FileGrants
		switch {
		case g == nil || !g.ShowablePlace(model.Path):
			return ErrNeverShown
		case at.tab == "" || g.Grant(at.tab, at.kind, model.Path) == nil:
			return ErrNotShown
		}
	}
	if model.PathInWorktree != "" {
		model.PathInWorktree = gitSpelling(model.WorktreePath, model.PathInWorktree)
	}
	return nil
}

// ReattachTab sends the views that the window watches for the layout tab called tab through their
// opening again, after the grant of its file ended (internal/store/filegrant Options.Lapsed): the
// view of a file that is no longer shown there is refused (ErrNotShown, SurfaceUpdate.Err), and
// the window draws its Show button in its place, with no wait for the page to read again.
func (m *Manager) ReattachTab(tab string) {
	if tab == "" {
		return
	}
	m.surf.mu.Lock()
	ins := slices.Collect(maps.Values(m.surf.inst))
	m.surf.mu.Unlock()
	for _, in := range ins {
		in.mu.Lock()
		for w := range in.watchers {
			if w.tab == tab && !w.left {
				w.left = true
				close(w.leave)
			}
		}
		in.mu.Unlock()
	}
}
