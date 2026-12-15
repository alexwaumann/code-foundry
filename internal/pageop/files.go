package pageop

import (
	"errors"
	"io/fs"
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
