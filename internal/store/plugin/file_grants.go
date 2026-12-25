package plugin

import (
	"errors"
	"fmt"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// FileGrants are the files that pages may not read and that the user showed to the view of one
// File tab (internal/store/filegrant): its page reads that file, and the page of no other tab.
type FileGrants interface {
	// Grant is what the page of the surface kind (SurfaceKind) in the layout tab called tab may
	// read of the file at path beside what pages may: nil for nothing.
	Grant(tab, kind, path string) fsx.Grant
	// Showable reports whether the user may show the file at path to a view of a File tab,
	// though pages may not read it.
	Showable(path string) bool
}

// ErrNotShown refuses a view of a File tab whose file pages may not read and the user has not
// shown in that tab: the window shows the Show button in its place (internal/command file.show).
var ErrNotShown = fmt.Errorf("%w: %w", ErrFailedPrecondition, errors.New("this file is shown to a plugin's view only when the user asks for it in its tab"))

// tabView is the layout tab that a surface is opened for, and its kind (SurfaceKind): a File
// tab's, for the file that the user showed there (FileGrants).
type tabView struct{ tab, kind string }

// openFile checks a file surface's file: one that pages may not read opens only in the tab that
// the user showed it in.
func (m *Manager) openFile(model *pluginsdk.UiContext, at tabView) error {
	if m.opts.FileRefused != nil && m.opts.FileRefused(model.Path) {
		g := m.opts.FileGrants
		switch {
		case g == nil || !g.Showable(model.Path):
			return fmt.Errorf("%w: pages may not read this file", ErrFailedPrecondition)
		case at.tab == "" || g.Grant(at.tab, at.kind, model.Path) == nil:
			return ErrNotShown
		}
	}
	if model.PathInWorktree != "" {
		model.PathInWorktree = gitSpelling(model.WorktreePath, model.PathInWorktree)
	}
	return nil
}
