package pageop

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"path/filepath"

	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The actions that open something in the user's editor, Finder or browser, as the app's own
// buttons and links do. Nothing else here hands a path or an address to another program.

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Action(pageapi.EditorOpen, editorOpen{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Action(pageapi.FileReveal, fileReveal{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Action(pageapi.URLOpen, urlOpen{d}) })
}

type editorOpen struct{ Deps }

func (p editorOpen) Normalize(a *pageapi.EditorOpenArgs) error { return p.fileTarget(&a.FileTarget) }

func (p editorOpen) Act(ctx context.Context, a pageapi.EditorOpenArgs) (none pageapi.None, err error) {
	o, err := p.openOptions(a.Path)
	if err != nil {
		return none, err
	}
	o.Line, o.App = a.Line, a.App
	return none, launched(p.Desktop.OpenEditor(ctx, o))
}

type fileReveal struct{ Deps }

func (p fileReveal) Normalize(a *pageapi.FileTarget) error { return p.fileTarget(a) }

func (p fileReveal) Act(ctx context.Context, a pageapi.FileTarget) (none pageapi.None, err error) {
	o, err := p.openOptions(a.Path)
	if err != nil {
		return none, err
	}
	return none, launched(p.Desktop.Reveal(ctx, o))
}

// openOptions is what is at path, for another app. A path that no page may read is an error
// here, where file.open has the app show it: whether another app opened it would tell the page
// what is there.
func (d Deps) openOptions(path string) (desktop.OpenOptions, error) {
	c, err := d.somethingAt(path)
	if err != nil {
		return desktop.OpenOptions{}, err
	}
	if c.IsDir {
		return desktop.OpenOptions{Dir: c.Path}, nil
	}
	_, checkout, _ := d.Checkout(c.Path)
	return desktop.OpenOptions{Dir: cmp.Or(checkout, filepath.Dir(c.Path)), File: c.Path}, nil
}

type urlOpen struct{ Deps }

func (urlOpen) Normalize(a *pageapi.URLOpenArgs) error {
	to, err := webAddress(a.URL)
	if err != nil {
		return err
	}
	a.URL = to.String()
	return nil
}

func (p urlOpen) Act(ctx context.Context, a pageapi.URLOpenArgs) (none pageapi.None, err error) {
	return none, launched(p.Desktop.OpenURL(ctx, a.URL))
}

// launched is how a launch ended, as an error for the page if the app did not open.
func launched(op operation.Op, err error) error {
	switch {
	case errors.Is(err, operation.ErrInvalidArgument):
		return &pageapi.Error{Code: pageapi.Invalid, Err: err}
	case err != nil:
		return err
	case !op.OK():
		return fmt.Errorf("%s failed: %s", op.Title, op.Summary)
	}
	return nil
}
