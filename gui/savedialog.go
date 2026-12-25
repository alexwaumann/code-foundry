package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// SaveFile shows the Mac's save dialog for file.write --save-as, as a sheet of the window that
// asks (the daemon named it), opened in folder with name filled in. It asks the user before it
// replaces a file, as macOS does. It returns the place the user picked, or "" when they cancel.
// The daemon writes there: the window never has what is written.
func (s *AppService) SaveFile(ctx context.Context, folder, name string) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("save dialog: %w", err)
	}
	app := application.Get()
	d := app.Dialog.SaveFile().
		CanCreateDirectories(true).
		SetButtonText("Save").
		SetFilename(name).
		SetDirectory(saveStart(folder, home, isDir))
	w, _ := ctx.Value(application.WindowKey).(application.Window)
	if w == nil {
		w = app.Window.Current()
	}
	if w != nil {
		// The command line may ask while the app is behind another: the sheet is the user's to answer.
		w.Show()
		w.Focus()
		d.AttachToWindow(w)
	}
	path, err := d.PromptForSingleSelection()
	if err != nil {
		return "", fmt.Errorf("save dialog: %w", err)
	}
	s.log.Debug("save dialog answered", "picked", path != "")
	return path, nil
}

// saveStart is the folder the save dialog opens in: folder when it is an absolute path, else
// home, and of that the nearest folder that is there.
func saveStart(folder, home string, isDir func(string) bool) string {
	if !filepath.IsAbs(folder) {
		return home
	}
	p := filepath.Clean(folder)
	for !isDir(p) && p != filepath.Dir(p) {
		p = filepath.Dir(p)
	}
	return p
}
