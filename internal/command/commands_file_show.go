package command

import (
	"context"
	"errors"

	"connectrpc.com/connect"
)

// file.show is the user's Show on a File tab whose file pages may not read, such as ~/.npmrc or
// ~/.ssh/config: the plugin's view chosen for File tabs may then read that file in that tab, and
// in no other (internal/store/filegrant). It is the window's alone, as the button is drawn by the
// window and never by the page: a thread, a page, a plugin or the CLI that opens such a file shows
// it to nobody, and the tab shows the button. The window's own opening of a file shows it too
// (api.Layout.WithShown).

// FileShower lets a File tab's view read its file (filegrant.Store.Show). Its error is a Connect
// error, with the code that says why.
type FileShower interface {
	Show(tab, file string) error
}

// RegisterFileShow registers file.show. A nil shower shows nothing.
func RegisterFileShow(r *Registry, shower FileShower) error {
	return r.Register(Command{
		Internal:     ForWindow,
		Name:         "file.show",
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Title:        "Show File in Its View",
		Description: "The window's Show button on a File tab whose file pages may not read, such as ~/.npmrc: the plugin's view chosen for File tabs " +
			"may read that file in that tab, and in no other, until the tab closes or goes to another file, something else takes the file's name, " +
			"another view is chosen, or the plugin is turned off or updated; the built-in view of File tabs reads it on when it takes the tab. " +
			"Of Code Foundry's own data only the files that the app opens for the user, such as its settings, are ever shown.",
		Category: "View",
		Args: []ArgSpec{
			{Name: "tab", Type: String, Required: true, Description: "The File tab: its id in the layout"},
			{Name: "path", Type: Path, Required: true, Description: "The file that the tab showed the user, absolute: refused when the tab shows another one now"},
		},
		Run: func(_ context.Context, _ Context, a Args) (Result, error) {
			if shower == nil {
				return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("no file is shown to a view here"))
			}
			if err := shower.Show(a.String("tab"), a.Path("path")); err != nil {
				return Result{}, err
			}
			return Result{Message: "shown"}, nil
		},
	})
}
