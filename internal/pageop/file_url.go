package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileURL, fileURL{d}) })
}

// FileLinks gives an open page addresses of files (preview.PageLinks).
type FileLinks interface {
	// URL is the address of the file at path until page ends.
	URL(page context.Context, path, revision string) (string, error)
}

// fileURL is an address of a file.
type fileURL struct{ Deps }

func (p fileURL) Normalize(a *pageapi.FileTarget) error { return p.fileTarget(a) }

func (p fileURL) Read(ctx context.Context, a pageapi.FileTarget) (pageapi.FileAddress, error) {
	page, ok := plugin.OpenPage(ctx)
	if !ok {
		return pageapi.FileAddress{}, pageapi.Errorf(pageapi.Unavailable, "the page is not open")
	}
	// Opened and not only looked at: an address of a file that cannot be read is of no use.
	f, c, err := p.openFile(a.Path)
	if err != nil {
		return pageapi.FileAddress{}, err
	}
	defer func() { _ = f.Close() }()
	url, err := p.Links.URL(page, a.Path, c.Revision)
	if err != nil {
		return pageapi.FileAddress{}, err
	}
	return pageapi.FileAddress{URL: url, MIME: fsx.MIMEOf(f, a.Path), Size: int(c.Size), Revision: c.Revision}, nil
}
