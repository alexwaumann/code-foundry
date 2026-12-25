package pageop

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// fileTarget makes an operation's path absolute, for Deps.Files.
func (d Deps) fileTarget(a *pageapi.FileTarget) error {
	path, err := d.Files.Resolve(a.Base, a.Path)
	if err != nil {
		return err
	}
	*a = pageapi.FileTarget{Path: path}
	return nil
}

// files is Deps.Files for a read made with ctx: it also reads the file that the user showed to
// the view whose read it is (fsx.GrantOf), which only file.stat and file.read are given
// (internal/store/plugin grantedReads).
func (d Deps) files(ctx context.Context) *fsx.Reader { return d.Files.Granting(fsx.GrantOf(ctx)) }

// openFile opens the file at path, which fileTarget made absolute, as a read with ctx may
// (files). The caller closes it. An error has its code.
func (d Deps) openFile(ctx context.Context, path string) (*os.File, fsx.FileContents, error) {
	f, c, err := d.files(ctx).Open(path)
	switch {
	case err != nil:
		return nil, c, fileError(err)
	case c.NotFound:
		return nil, c, pageapi.Errorf(pageapi.NotFound, "there is no file at %s", path)
	case c.IsDir:
		return nil, c, pageapi.Errorf(pageapi.Invalid, "%s is a folder", path)
	}
	return f, c, nil
}

// somethingAt is the file or the folder at path, which fileTarget made absolute. An error has
// its code.
func (d Deps) somethingAt(path string) (fsx.FileContents, error) {
	c, err := d.Files.Stat(path)
	switch {
	case err != nil:
		return c, fileError(err)
	case c.NotFound:
		return c, pageapi.Errorf(pageapi.NotFound, "there is nothing at %s", path)
	}
	return c, nil
}

// fileError is an error of Deps.Files with a code. A path that is refused is invalid and not
// not-found: the user can see the file, and asking again never helps.
func fileError(err error) error {
	code := pageapi.Failed
	switch {
	case errors.Is(err, fsx.ErrInvalidArgument):
		code = pageapi.Invalid
	case errors.Is(err, fs.ErrNotExist):
		code = pageapi.NotFound
	case errors.Is(err, fsx.ErrNotPermitted): // until the user allows it in System Settings
		code = pageapi.Unavailable
	}
	return &pageapi.Error{Code: code, Err: err}
}

// mediaKind is what shows a file of that MIME type.
func mediaKind(mime string) pageapi.MediaKind {
	kind, _, _ := strings.Cut(mime, "/")
	switch {
	case mime == "application/pdf":
		return "pdf"
	case kind == "image" || kind == "audio" || kind == "video":
		return pageapi.MediaKind(kind)
	}
	return ""
}
