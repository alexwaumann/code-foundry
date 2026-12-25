package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A plugin's view of a File tab is the editor of that tab's file, and does with the user's unsaved
// text what the window's own editor does (internal/command commands_file_unsaved.go): it hands it
// in, saves it and drops it through the commands, which hold it to its tab's file, and reads it
// back here, under the same rule (plugin.FileGuard).
func init() {
	provide(func(d Deps) plugin.Provider { return plugin.ByCommand(pageapi.FileEdit, d.fileEditTarget, nil) })
	provide(func(d Deps) plugin.Provider { return plugin.ByCommand(pageapi.FileDiscard, d.fileDiscardTarget, nil) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileUnsaved, fileUnsaved{d}) })
}

func (d Deps) fileEditTarget(a *pageapi.FileEditArgs) error { return d.fileTarget(&a.FileTarget) }

func (d Deps) fileDiscardTarget(a *pageapi.FileDiscardArgs) error {
	return d.fileTarget(&a.FileTarget)
}

// fileUnsaved is file.unsaved: what the user typed in the file of the view's File tab and did not
// save. It is read for that call alone, never prefetched or watched, so the text stays where it is
// held and nowhere else.
type fileUnsaved struct{ Deps }

var _ plugin.FileGuard[pageapi.FileTarget] = fileUnsaved{}

// Normalize makes the path absolute and where its links lead: the store's key, which CheckFile
// holds to the tab's file, and which the read then takes as it is.
func (f fileUnsaved) Normalize(a *pageapi.FileTarget) error {
	if err := f.fileTarget(a); err != nil {
		return err
	}
	a.Path = fsx.RealPath(a.Path)
	return nil
}

// CheckFile refuses another file than the view's tab's.
func (fileUnsaved) CheckFile(file string, a pageapi.FileTarget) error {
	if a.Path != file {
		return pageapi.Errorf(pageapi.Invalid, "a view reads what the user typed and did not save only of the file of its own File tab, %s, and not of %s", file, a.Path)
	}
	return nil
}

func (f fileUnsaved) Read(_ context.Context, a pageapi.FileTarget) (pageapi.UnsavedText, error) {
	if f.Unsaved == nil {
		return pageapi.UnsavedText{}, pageapi.Errorf(pageapi.NotFound, "%s has no unsaved text", a.Path)
	}
	t, ok := f.Unsaved.Get(a.Path)
	if !ok {
		return pageapi.UnsavedText{}, pageapi.Errorf(pageapi.NotFound, "%s has no unsaved text", a.Path)
	}
	return pageapi.UnsavedText{Path: t.Path, Text: t.Text, Etag: t.Etag, Base: t.Base}, nil
}
