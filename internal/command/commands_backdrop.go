package command

import (
	"context"
	"reflect"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// BackdropBackend adds and removes the user's backdrop pictures (internal/api's Settings).
type BackdropBackend interface {
	ImportBackdrop(ctx context.Context, path string) (pageapi.Backdrop, error)
	RemoveBackdrop(ctx context.Context, name string) error
}

// RegisterBackdrops registers backdrop.import and backdrop.remove: the settings page's gallery,
// the window's alone (ForWindow) as its reads backdrop.list and backdrop.read are. A picture
// is the user's choice of what the window shows, and a model has no use for one.
func RegisterBackdrops(r *Registry, b BackdropBackend) error {
	return r.RegisterAll(needs(b,
		Command{
			Name: "backdrop.import", Internal: ForWindow, NoPalette: true, NoKeybinding: true, NoIndex: true,
			Title: "Add Backdrop", Category: "Settings",
			Description: "Copy a PNG, JPEG, WebP or GIF picture (at most 24 MiB) in as a backdrop and use it: " +
				"appearance.backdrop is then custom and appearance.backdrop_file its name. The same picture again keeps one copy.",
			JSON: reflect.TypeFor[pageapi.Backdrop](),
			Args: []ArgSpec{{Name: "path", Type: Path, Required: true, Positional: true, Description: "The picture"}},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				e, err := b.ImportBackdrop(ctx, a.Path("path"))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: "added backdrop " + e.Name, JSON: e}, nil
			},
		},
		Command{
			Name: "backdrop.remove", Internal: ForWindow, NoPalette: true, NoKeybinding: true, NoIndex: true,
			Title: "Remove Backdrop", Category: "Settings",
			Description: "Delete a backdrop picture. When appearance.backdrop_file names it, that is cleared, and a custom backdrop falls back to forest.",
			JSON:        NoJSON,
			Args:        []ArgSpec{{Name: "name", Type: String, Required: true, Positional: true, Description: "Its name, as backdrop.list gives it"}},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if err := b.RemoveBackdrop(ctx, a.String("name")); err != nil {
					return Result{}, err
				}
				return Result{Message: "removed backdrop " + a.String("name")}, nil
			},
		},
	)...)
}
