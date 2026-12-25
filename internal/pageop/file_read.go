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
	case a.After != "" && (a.Tail || a.Offset != 0):
		return errors.New("after says where to begin, so it takes no offset and no tail")
	}
	if _, err := parseMark(a.After); err != nil {
		return err
	}
	return p.fileTarget(&a.FileTarget)
}

func (p fileRead) Read(ctx context.Context, a pageapi.FileReadArgs) (pageapi.FilePart, error) {
	f, c, err := p.openFile(ctx, a.Path)
	if errors.Is(err, fsx.ErrInvalidArgument) {
		// What a thread was sent is in Code Foundry's own data, which no page reads otherwise,
		// and which can be outside the home folder.
		if part, ok, err := p.attachment(ctx, a); ok {
			return part, err
		}
	}
	if err != nil {
		return pageapi.FilePart{}, err
	}
	defer func() { _ = f.Close() }()
	changed := pageapi.Errorf(pageapi.Changed, "%s has changed", a.Path)
	if a.Etag != "" && a.Etag != c.Revision {
		return pageapi.FilePart{}, changed
	}
	after, err := parseMark(a.After)
	if err != nil {
		return pageapi.FilePart{}, err
	}
	before, err := after.bytes(f)
	if errors.Is(err, errNotThere) {
		return pageapi.FilePart{}, pageapi.Errorf(pageapi.Changed, "%s was written anew", a.Path)
	} else if err != nil {
		return pageapi.FilePart{}, fileError(err)
	}
	s, err := fsx.ReadSlice(f, a.Path, max(c.Size, after.end()), fsx.SliceRange{
		Offset: int64(a.Offset) + after.end(), Length: int64(a.Length), Tail: a.Tail, MaxJSON: contentsBytes,
	})
	if err != nil {
		return pageapi.FilePart{}, fileError(err)
	}
	if a.Etag != "" && !c.Unchanged(f) {
		return pageapi.FilePart{}, changed
	}
	out := pageapi.FilePart{Etag: c.Revision, Size: int(s.Size), Offset: int(s.Offset), Next: int(s.Next), Binary: s.Binary,
		Mark: markOf(s.Offset, before, s.Contents).String()}
	out.MIME = fsx.MIMEOf(f, a.Path)
	if s.Text {
		text := string(s.Contents)
		out.Text = &text
	} else {
		out.Contents = s.Contents
	}
	return out, nil
}
