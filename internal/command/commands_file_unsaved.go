package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The text the user typed in the app's editor and has not saved is held by the daemon, in memory
// only (internal/store/unsaved), so that it outlives the window and the view it was typed in. It is
// the user's: the window hands it in (file.edit), reads it back (file.unsaved), saves it
// (file.write without text) and drops it (file.discard), and so does a plugin's view of a File
// tab, for that tab's file alone (Context.ViewFile): the file view is to be a plugin's, and the
// view is the editor then. A thread, the CLI, an HTML page, Ember and any other view are refused,
// since a half-typed text must not land on disk because an agent asked, and is often a secret.
// Everybody may know that a file has unsaved text (file.stat), and nothing else of it.

// UnsavedTexts is the daemon's unsaved text (unsaved.Store).
type UnsavedTexts interface {
	Edit(real, asked, text, etag string) (unsaved.Text, error)
	Discard(real, etag string) (bool, error)
	Saved(real, etag, written string) bool
	Get(real string) (unsaved.Text, bool)
	Has(real string) bool
	List() []unsaved.Entry
}

// mayHoldText reports whether the caller may hand in, read back, save or drop the user's unsaved
// text of the file whose links lead to real: the user's window, and a plugin's view of the file's
// own File tab.
func mayHoldText(uctx Context, real string) bool { return uctx.FromWindow() || uctx.ViewOf(real) }

// notTheirs is the refusal of a caller who may not touch the user's unsaved text of p. A view
// that names another file than its tab's has the wrong path, and hears which is its own.
func notTheirs(uctx Context, what, p string) error {
	const whose = "what the user typed in the app's editor and did not save, which is theirs alone"
	if uctx.ViewOf(uctx.ViewFile) {
		return InvalidArg("path", "%s %s: a view does it only for the file of its own File tab, %s, and not for %s", what, whose, tildePath(uctx.ViewFile), tildePath(p))
	}
	return connect.NewError(connect.CodePermissionDenied, fmt.Errorf("%s %s: only the app's window and a plugin's view of the file's own File tab do", what, whose))
}

// UnsavedFile is one file of file.unsaved: Text only for the file that was asked for.
type UnsavedFile struct {
	Path  string  `json:"path"`
	Asked string  `json:"asked"`
	Etag  string  `json:"etag"`
	Base  string  `json:"base,omitempty"`
	Size  int     `json:"size"`
	Text  *string `json:"text,omitempty"`
}

// UnsavedFiles is file.unsaved's JSON result.
type UnsavedFiles struct {
	Files []UnsavedFile `json:"files"`
}

// unsavedCommands are file.edit, file.discard and file.unsaved.
func (d FileWriteDeps) unsavedCommands() []Command {
	target := []ArgSpec{
		{Name: "path", Type: Path, Required: true, Positional: true, Description: "The file: absolute, ~/…, or relative to --base"},
		{Name: "base", Type: Path, Description: "The folder a relative path starts from"},
	}
	return []Command{
		{
			Name:  "file.edit",
			Title: "Hand In Unsaved Text",
			Description: fmt.Sprintf("The app's window, or a plugin's view of a File tab for that tab's file, hands Code Foundry what the user typed in its editor and has not saved, at most %s of a file and %s in all. "+
				"It is held in memory only, until it is saved or dropped, or Code Foundry stops, and only they read it back: "+
				"anybody else is refused, and file.stat tells only that a file has unsaved text.", byteSize(unsaved.MaxText), byteSize(unsaved.MaxTotal)),
			Category:     "View",
			NoPalette:    true,
			NoKeybinding: true,
			NoIndex:      true,
			JSON:         reflect.TypeFor[pageapi.FileEdited](),
			Args: append(target,
				ArgSpec{Name: "text", Type: String, Required: true, AllowEmpty: true, ShowSize: true, Description: "The text, the whole file"},
				ArgSpec{Name: "etag", Type: String, Description: "What the text was typed over: the etag the last file.edit of this file gave, or for the first one the file's (file.stat, file.read; none for a file that is not there)"},
			),
			Run: d.edit,
		},
		{
			Name:         "file.discard",
			Title:        "Drop Unsaved Text",
			Description:  "The app's window, or a plugin's view of a File tab for that tab's file, drops what the user typed in its editor and did not save, as they asked. Anybody else is refused.",
			Category:     "View",
			NoPalette:    true,
			NoKeybinding: true,
			NoIndex:      true,
			JSON:         reflect.TypeFor[pageapi.FileDiscarded](),
			Args: append(target,
				ArgSpec{Name: "etag", Type: String, Description: "Only while the text is this one, the etag file.edit gave: newer text from another tab stays"},
			),
			Run: d.discard,
		},
		{
			Internal:     ForWindow,
			Name:         "file.unsaved",
			Title:        "Unsaved Text",
			Description:  "The files with unsaved text, and with a path that file's text, for the window to show again after it reloaded.",
			Category:     "View",
			NoPalette:    true,
			NoKeybinding: true,
			ReadOnly:     true,
			JSON:         reflect.TypeFor[UnsavedFiles](),
			Args: []ArgSpec{
				{Name: "path", Type: Path, Positional: true, Description: "The file whose text to give"},
				{Name: "base", Type: Path, Description: "The folder a relative path starts from"},
			},
			Run: d.listUnsaved,
		},
	}
}

func (d FileWriteDeps) edit(_ context.Context, uctx Context, a Args) (Result, error) {
	p := a.Path("path")
	real := fsx.RealPath(p)
	if !mayHoldText(uctx, real) {
		return Result{}, notTheirs(uctx, "file.edit holds", p)
	}
	if d.Unsaved == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("no unsaved text here"))
	}
	t, err := d.Unsaved.Edit(real, p, a.String("text"), strings.TrimSpace(a.String("etag")))
	switch {
	case errors.Is(err, unsaved.ErrBehind):
		return Result{}, Failed(&pageapi.Error{Code: pageapi.Changed, Err: fmt.Errorf("newer unsaved text of %s is held, from another tab or window: this text was not taken", p)})
	case errors.Is(err, unsaved.ErrTooLarge):
		return Result{}, InvalidArg("text", "is %s, more than the %s the editor takes", byteSize(len(a.String("text"))), byteSize(unsaved.MaxText))
	case errors.Is(err, unsaved.ErrFull):
		return Result{}, connect.NewError(connect.CodeResourceExhausted, fmt.Errorf("unsaved text already takes %s, the most Code Foundry keeps: save or discard another file's to make room", byteSize(unsaved.MaxTotal)))
	case err != nil:
		return Result{}, err
	}
	return Result{Message: "holding the unsaved text of " + p, JSON: pageapi.FileEdited{Path: t.Path, Etag: t.Etag}}, nil
}

func (d FileWriteDeps) discard(_ context.Context, uctx Context, a Args) (Result, error) {
	p := a.Path("path")
	real := fsx.RealPath(p)
	if !mayHoldText(uctx, real) {
		return Result{}, notTheirs(uctx, "file.discard drops", p)
	}
	if d.Unsaved == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("no unsaved text here"))
	}
	ok, err := d.Unsaved.Discard(real, strings.TrimSpace(a.String("etag")))
	if errors.Is(err, unsaved.ErrBehind) {
		return Result{}, Failed(&pageapi.Error{Code: pageapi.Changed, Err: fmt.Errorf("newer unsaved text of %s was handed in since, from another tab or window: nothing was dropped", p)})
	}
	if err != nil {
		return Result{}, err
	}
	msg := "dropped the unsaved text of " + p
	if !ok {
		msg = p + " has no unsaved text"
	}
	return Result{Message: msg, JSON: pageapi.FileDiscarded{Path: real, Discarded: ok}}, nil
}

func (d FileWriteDeps) listUnsaved(_ context.Context, _ Context, a Args) (Result, error) {
	if d.Unsaved == nil {
		return Result{JSON: UnsavedFiles{Files: []UnsavedFile{}}}, nil
	}
	out := UnsavedFiles{Files: []UnsavedFile{}}
	if p := a.Path("path"); p != "" {
		if t, ok := d.Unsaved.Get(fsx.RealPath(p)); ok {
			out.Files = append(out.Files, UnsavedFile{Path: t.Path, Asked: t.Asked, Etag: t.Etag, Base: t.Base, Size: len(t.Text), Text: &t.Text})
		}
		return Result{Message: fmt.Sprintf("%d file", len(out.Files)), JSON: out}, nil
	}
	for _, e := range d.Unsaved.List() {
		out.Files = append(out.Files, UnsavedFile{Path: e.Path, Asked: e.Asked, Etag: e.Etag, Base: e.Base, Size: e.Size})
	}
	return Result{Message: fmt.Sprintf("%d files", len(out.Files)), JSON: out}, nil
}

// UnsavedNote is what ending the daemon does to the user's unsaved text, as a sentence that ends
// in a space: "The unsaved text of ~/a.go is lost. ", with unless before the full stop; "" for
// none.
func UnsavedNote(files []unsaved.Entry, unless string) string {
	if len(files) == 0 {
		return ""
	}
	names := make([]string, 0, 3)
	for _, f := range files[:min(len(files), 3)] {
		names = append(names, tildePath(f.Path))
	}
	list := strings.Join(names, ", ")
	if len(files) > 3 {
		list += fmt.Sprintf(" and %d more", len(files)-3)
	}
	if unless != "" {
		unless = ", " + unless
	}
	if len(files) == 1 {
		return "The unsaved text of " + list + " is lost" + unless + ". "
	}
	return fmt.Sprintf("The unsaved text of %d files (%s) is lost%s. ", len(files), list, unless)
}
