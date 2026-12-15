package pageop

import (
	"context"
	"errors"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileRead, fileRead{d}) })
}

// fileRead is a part of a file.
type fileRead struct{ Deps }

func (p fileRead) Normalize(a *pageapi.FileReadArgs) error {
	switch {
	case a.Offset < 0 || a.Length < 0:
		return errors.New("offset and length are not negative")
	case a.Tail && a.Offset != 0:
		return errors.New("tail reads the end, so it takes no offset")
	}
	return p.fileTarget(&a.FileTarget)
}

func (p fileRead) Read(_ context.Context, a pageapi.FileReadArgs) (pageapi.FilePart, error) {
	f, c, err := p.Files.Open(a.Path)
	switch {
	case err != nil:
		return pageapi.FilePart{}, fileError(err)
	case c.NotFound:
		return pageapi.FilePart{}, pageapi.Errorf(pageapi.NotFound, "there is no file at %s", a.Path)
	case c.IsDir:
		return pageapi.FilePart{}, pageapi.Errorf(pageapi.Invalid, "%s is a folder", a.Path)
	}
	defer func() { _ = f.Close() }()
	changed := pageapi.Errorf(pageapi.Changed, "%s has changed", a.Path)
	if a.Revision != "" && a.Revision != c.Revision {
		return pageapi.FilePart{}, changed
	}
	s, err := fsx.ReadSlice(f, a.Path, c.Size, fsx.SliceRange{
		Offset: int64(a.Offset), Length: int64(a.Length), Tail: a.Tail, MaxJSON: contentsBytes,
	})
	if err != nil {
		return pageapi.FilePart{}, fileError(err)
	}
	if a.Revision != "" && !c.Unchanged(f) {
		return pageapi.FilePart{}, changed
	}
	out := pageapi.FilePart{Revision: c.Revision, Size: int(s.Size), Offset: int(s.Offset), Next: int(s.Next), Binary: s.Binary}
	if s.Text {
		text := string(s.Contents)
		out.Text = &text
	} else {
		out.Contents = s.Contents
	}
	return out, nil
}
