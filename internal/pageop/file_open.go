package pageop

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.ToTab(pageapi.FileOpen, fileOpen{d}) })
}

// fileOpen is a File tab of the app, for the user and not for the page. So it may be of a file
// that no page may read. The tab then opens without a look at the path, since a file that is
// not there would be an error for the page, which is how it could tell.
type fileOpen struct{ Deps }

func (p fileOpen) Normalize(a *pageapi.FileOpenArgs) error {
	if a.EndLine > 0 && (a.Line == 0 || a.EndLine < a.Line) {
		return errors.New("endLine is the last line of a range, and line is its first")
	}
	if a.Look != "" && a.Edit {
		return errors.New("look goes without edit, which opens the file to edit")
	}
	if err := p.fileTarget(&a.FileTarget); err != nil {
		return err
	}
	// As the command file.open --look has it (internal/command htmlFile).
	if ext := strings.ToLower(filepath.Ext(a.Path)); a.Look != "" && ext != ".html" && ext != ".htm" {
		return fmt.Errorf("%s is not an .html or .htm file: the app shows only an HTML page as it is itself, "+
			"and how any other file looks, Markdown too, is the business of the viewer chosen for files", a.Path)
	}
	return nil
}

// openedNow is a tab's seq, which makes the same place asked for again another request
// (the commands file.open and diff.open do so too).
func openedNow() string { return strconv.FormatInt(time.Now().UnixMilli(), 10) }

func (p fileOpen) Find(_ context.Context, a pageapi.FileOpenArgs) (*layout.Tab, error) {
	c, err := p.somethingAt(a.Path)
	switch {
	case errors.Is(err, fsx.ErrRefused):
		c.Path = fsx.OnDiskPath(a.Path)
	case err != nil:
		return nil, err
	case c.IsDir:
		return nil, pageapi.Errorf(pageapi.Invalid, "%s is a folder", c.Path)
	}
	project, base, _ := p.Checkout(c.Path)
	if base == "" {
		base = filepath.Dir(c.Path)
	}
	tb := &layout.Tab{Kind: "file", Title: filepath.Base(c.Path), Params: map[string]string{"project": project, "base": base, "path": c.Path}}
	if a.Line > 0 {
		tb.Params["line"], tb.Params[layout.SeqParam] = strconv.Itoa(a.Line), openedNow()
	}
	if a.EndLine > a.Line {
		tb.Params["endLine"] = strconv.Itoa(a.EndLine)
	}
	if a.Edit {
		tb.Params["edit"] = "1"
	}
	// An open tab of the file changes its look alone (layout reopenFile).
	if a.Look != "" {
		tb.Params["look"] = string(a.Look)
	}
	return tb, nil
}
