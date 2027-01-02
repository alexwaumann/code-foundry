package command

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/pageexport"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// page.export writes a page as one file that shows the same outside the app: the daemon reads it
// as the page reads itself in a tab, and puts its styles, scripts and images in it
// (internal/pageexport). The file is written with the File tab's writer, which file.write shares.

// PageExporter makes the page at path (absolute) into one file: its contents, and what it has
// not got. A path that is no page it may show is an InvalidArgument.
type PageExporter func(ctx context.Context, path string) (html []byte, warnings []string, err error)

// PageExportDeps are RegisterPageExport's dependencies. A nil Export or Files fails it with
// Unimplemented.
type PageExportDeps struct {
	Export PageExporter
	Files  FileExporter
}

// RegisterPageExport registers page.export.
func RegisterPageExport(r *Registry, d PageExportDeps) error {
	if d.Files == nil {
		d.Files = noFileExports{}
	}
	return r.RegisterAll(Command{
		Name:  "page.export",
		Page:  &PageAction{Changes: []string{"file.stat"}},
		Title: "Export Page",
		Description: "Write a page as one HTML file that looks the same anywhere: its styles, the app's theme among them, its own scripts and its images go into it. " +
			"What one file cannot hold, the bridge and the page library's React modules, is said in a warning. A file already there is replaced only after the user agrees.",
		Category:     pageCategory,
		NoPalette:    true,
		NoKeybinding: true,
		JSON:         reflect.TypeFor[pageapi.PageExported](),
		Args: []ArgSpec{
			{Name: "path", Type: Path, Required: true, Positional: true, Description: "The page: an .html or .htm file"},
			{Name: "to", Type: Path, Required: true, Positional: true, Description: "The file to write, under the home directory, in a folder that exists"},
			exportReplacesArg,
		},
		Confirm:      "Replace {to}?",
		ConfirmLabel: "Replace",
		BindConfirm:  exportReplacesArg.Name,
		ConfirmIf: func(ctx context.Context, _ Context, a Args) bool {
			t, err := d.target(ctx, a)
			return err == nil && t.Exists
		},
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
			t, err := d.target(ctx, a)
			if err != nil {
				return "", ""
			}
			return "Replace " + filepath.Base(t.Path) + "?",
				fmt.Sprintf("There is already a file with this name in %s, %s.", tildePath(filepath.Dir(t.Path)), byteSize(int(t.Size)))
		},
		ConfirmBind: func(ctx context.Context, _ Context, a Args, _ string) string {
			t, err := d.target(ctx, a)
			if err != nil || !t.Exists {
				return ""
			}
			return exportStamp(t)
		},
		Run: d.run,
	})
}

// target is the file page.export writes, as it is now.
func (d PageExportDeps) target(ctx context.Context, a Args) (ExportTarget, error) {
	to := a.Path("to")
	if !strings.EqualFold(filepath.Ext(to), ".html") && !strings.EqualFold(filepath.Ext(to), ".htm") {
		return ExportTarget{}, InvalidArg("to", "%s is not an .html or .htm file", to)
	}
	if strings.HasPrefix(filepath.Base(to), ".") {
		return ExportTarget{}, InvalidArg("to", "%s starts with a dot, where programs keep their settings: choose another name", to)
	}
	t, err := d.Files.ExportTarget(ctx, filepath.Dir(to), filepath.Base(to))
	if err != nil {
		return ExportTarget{}, toArg(err)
	}
	return t, nil
}

func (d PageExportDeps) run(ctx context.Context, uctx Context, a Args) (Result, error) {
	if d.Export == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("no page exports here"))
	}
	path := a.Path("path")
	switch strings.ToLower(filepath.Ext(path)) {
	case ".html", ".htm":
	default:
		return Result{}, InvalidArg("path", "%s is not an .html or .htm file", path)
	}
	t, err := d.target(ctx, a)
	if err != nil {
		return Result{}, err
	}
	contents, warnings, err := d.Export(ctx, path)
	if err != nil {
		var ce *connect.Error
		if errors.As(err, &ce) && ce.Code() == connect.CodeInvalidArgument {
			return Result{}, InvalidArg("path", "%s", strings.TrimPrefix(ce.Message(), "invalid argument: "))
		}
		return Result{}, err
	}
	w := ExportWrite{Dir: filepath.Dir(t.Path), Rel: filepath.Base(t.Path), Contents: contents, Max: pageexport.MaxBytes}
	switch replaces := a.String(exportReplacesArg.Name); {
	case replaces != "":
		size, modified, ok := parseExportStamp(replaces)
		if !ok {
			return Result{}, InvalidArg(exportReplacesArg.Name, "argument %q names no file that was asked about", exportReplacesArg.Name)
		}
		w.Replace = &ExportTarget{Path: t.Path, Exists: true, Size: size, ModifiedAt: modified}
	case ConfirmedIn(ctx) && !uctx.Unnamed():
		w.Force = true // the CLI's --yes: replace what is there
	}
	written, conflict, err := d.Files.ExportFile(ctx, w)
	switch {
	case err != nil:
		return Result{}, toArg(err)
	case conflict && w.Replace != nil:
		return Result{}, refuse.Said(pageapi.Changed, fmt.Errorf("%s changed since you were asked; nothing was written, so ask again", t.Path))
	case conflict:
		return Result{}, refuse.Said(pageapi.Changed, fmt.Errorf("%s exists now; nothing was written, so ask again", t.Path))
	}
	if warnings == nil {
		warnings = []string{}
	}
	msg := fmt.Sprintf("wrote %s (%s)", written.Path, byteSize(int(written.Size)))
	for _, w := range warnings {
		msg += "\nwarning: " + w
	}
	return Result{
		Message: msg,
		JSON:    pageapi.PageExported{Path: written.Path, Size: int(written.Size), Replaced: t.Exists, Warnings: warnings},
	}, nil
}

// toArg is an ExportTarget or ExportFile refusal as the to arg's error.
func toArg(err error) error {
	var ce *connect.Error
	if errors.As(err, &ce) && ce.Code() == connect.CodeInvalidArgument {
		return InvalidArg("to", "%s", strings.TrimPrefix(ce.Message(), "invalid argument: "))
	}
	return err
}
