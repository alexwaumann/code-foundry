package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"path/filepath"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// file.write --save-as lets the user pick the place in the Mac's save dialog, for a page or a
// view that has something to save and lets the user choose where. The daemon names the window
// that shows it (internal/windowdialog), the window's host shows it, and the daemon writes what
// the caller passed where the user picked: the window never has it.

// ViewSaveAs is the ShowView name of file.write --save-as. The window whose events stream's
// client id is its "window" param shows the Mac's save dialog as a sheet, opened in the "folder"
// param with the "name" param filled in, and answers the dialog in its "id" param with
// file.picked. Every other window leaves it.
const ViewSaveAs = "file.save-as"

// SaveDialogs show the Mac's save dialog in the window in front (windowdialog.Dialogs), and
// answer with the place picked, absolute.
type SaveDialogs interface {
	Ask(ctx context.Context, show func(id, window string)) (windowdialog.Answer[string], error)
	Answered(id, window string, ans windowdialog.Answer[string]) error
}

// SaveDialogWords are the save dialog's errors (windowdialog.Words).
var SaveDialogWords = windowdialog.Words{
	NoWindow: "no app window is open to show the save dialog",
	Busy:     "the window in front shows a save dialog already",
	Gone:     "the window closed before a place was picked",
	NotAsked: "no save dialog waits for that answer",
}

// saveAs is file.write --save-as: the user picks the place, and what the caller passed is
// written there. The dialog asks before it replaces a file, so this does not.
func (d FileWriteDeps) saveAs(ctx context.Context, uctx Context, a Args) (Result, error) {
	switch {
	case uctx.Agent:
		// A thread names its own paths; a page or a view asks from the user's click.
		return Result{}, connect.NewError(connect.CodePermissionDenied, errors.New("save-as puts the Mac's save dialog in front of the user, which a thread does not do: "+
			"write to a path that you name, or ask the user in your reply where it should go"))
	case a.Given("etag") || a.Bool("create"):
		return Result{}, InvalidArg("save-as", "the user decides in the save dialog whether a file that is there is replaced: pass no etag and no create with it")
	case !a.Given("text") && !a.Blank("text") && !a.Given("contents") && !a.Blank("contents"):
		return Result{}, InvalidArg("text", "save-as writes what you pass: --text, or --contents in base64 for bytes")
	}
	contents, err := writeContents(a)
	if err != nil {
		return Result{}, err
	}
	if d.Dialogs == nil || d.Emitter == nil {
		return Result{}, notShown(fmt.Errorf("%w, so nothing was written", SaveDialogWords.Err(windowdialog.ErrNoWindow)))
	}
	suggested := a.Path("path")
	params := map[string]string{"folder": filepath.Dir(suggested), "name": filepath.Base(suggested)}
	// The Mac's save dialog, unlike the app's own, keeps its limit: it is file.write's, whose
	// limits are the operation's whatever it is given, and the app cannot take the sheet down
	// when its caller goes. Past it the window still shows the sheet, and its answer writes nothing.
	wait := cmp.Or(d.SaveWait, pageapi.UserWait)
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	ans, err := d.Dialogs.Ask(ctx, func(id, window string) {
		params["id"], params["window"] = id, window
		d.Emitter.Emit(showViewIntent(ViewSaveAs, params))
	})
	switch {
	case errors.Is(err, windowdialog.ErrNoWindow):
		return Result{}, notShown(fmt.Errorf("%w, so nothing was written: open the app (code-foundry app open), or write to a path that you name", err))
	case errors.Is(err, windowdialog.ErrBusy):
		return Result{}, Failed(&pageapi.Error{Code: pageapi.TooMany, Err: fmt.Errorf("%w, which the user answers first: nothing was written", err)})
	case errors.Is(err, windowdialog.ErrGone):
		return Result{}, notShown(fmt.Errorf("%w: nothing was written", err))
	case errors.Is(err, context.DeadlineExceeded) && ctx.Err() != nil:
		return Result{}, Failed(&pageapi.Error{Code: pageapi.Timeout, Err: fmt.Errorf("no place was picked in time (%v): nothing was written", wait)})
	case err != nil:
		return Result{}, err
	case ans.NoDialog:
		return Result{}, notShown(errors.New("the window in front is a browser, which has no save dialog of the Mac's, so nothing was written: open the app (code-foundry app open), or write to a path that you name"))
	case ans.Failed:
		return Result{}, Failed(errors.New("the app's window could not show the save dialog, so nothing was written"))
	case ans.Cancelled || ans.Value == "":
		return Result{}, Failed(pageapi.Errorf(pageapi.Declined, "the user closed the save dialog: nothing was written"))
	}
	out, err := d.Files.WriteAnywhere(ctx, FileWrite{Path: ans.Value, Contents: contents, Force: true})
	if err != nil {
		return Result{}, writeRefusal(err)
	}
	if out.Conflict {
		// Something appeared there, or went, between the dialog and the write.
		return Result{}, Failed(&pageapi.Error{Code: pageapi.Changed, Err: fmt.Errorf("%s changed while it was written, so nothing was written", out.Path)})
	}
	msg := fmt.Sprintf("saved %s (%s), where the user picked", out.Path, byteSize(int(out.Size)))
	held := d.Unsaved != nil && d.Unsaved.Has(fsx.RealPath(out.Path))
	if held {
		msg += "; the user has unsaved text of it in the app, which they now see as changed on disk"
	}
	return Result{
		Message: msg,
		JSON:    pageapi.FileWritten{Path: out.Path, Etag: out.Etag, Size: int(out.Size), Created: out.Created, Unsaved: held},
	}, nil
}

// notShown is a dialog's call that could not be: unavailable, as no dialog could show or answer
// there now, which another window in front may.
func notShown(err error) error {
	return Passing("%w", err)
}

// picked is file.picked: the window's answer to the dialog that it showed for file.write --save-as.
func (d FileWriteDeps) picked() Command {
	return Command{
		Internal:     ForWindow,
		Name:         "file.picked",
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Title:        "Answer the Save Dialog",
		Description:  "The window's answer to the save dialog that file.write --save-as had it show: the place the user picked, that they cancelled, that the window has no such dialog, as a browser has not, or that it could not show it.",
		Category:     "View",
		Args: []ArgSpec{
			{Name: "dialog", Type: String, Required: true, Description: "The dialog's id, the ShowView's id"},
			{Name: "window", Type: String, Required: true, Description: "The window that answers: its events stream's client id"},
			{Name: "answer", Type: Enum, Enum: []string{"picked", "cancelled", "no-dialog", "failed"}, Required: true, Description: "What became of the dialog"},
			{Name: "path", Type: Path, Description: "With picked: the place, absolute"},
		},
		Run: func(_ context.Context, _ Context, a Args) (Result, error) {
			var ans windowdialog.Answer[string]
			switch a.String("answer") {
			case "picked":
				if ans.Value = a.Path("path"); ans.Value == "" {
					return Result{}, InvalidArg("path", "picked needs the place that the user picked")
				}
			case "cancelled":
				ans.Cancelled = true
			case "no-dialog":
				ans.NoDialog = true
			default:
				ans.Failed = true
			}
			if d.Dialogs == nil {
				return Result{}, connect.NewError(connect.CodeFailedPrecondition, SaveDialogWords.Err(windowdialog.ErrNotAsked))
			}
			if err := d.Dialogs.Answered(a.String("dialog"), a.String("window"), ans); err != nil {
				return Result{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("%w: it ended, so nothing is written there", err))
			}
			return Result{}, nil
		},
	}
}
