package command

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// file.write writes a file anywhere the user can, for a thread, a page, a plugin and the CLI
// alike, and asks nobody: what Claude's permission mode let through is not asked again, and a
// trusted page may do what its user may. Only Code Foundry's own data is refused, but for the
// folders threads write in anyway (paths.ThreadWrites). Nothing is replaced by accident: a file
// that is there is replaced only with its etag, so the caller has looked at it first.

// MaxWriteBytes is the most file.write writes at once: what the File tab edits (fsx.MaxWriteBytes).
const MaxWriteBytes = 1 << 20

// FileWrite is one file.write: Contents at Path (absolute). Etag is the file it replaces; Create
// makes a new one; Force replaces whatever file is there, as the user said in the save dialog.
// Without any, a file that is there is not replaced.
type FileWrite struct {
	Path     string
	Contents []byte
	Etag     string
	Create   bool
	Force    bool
}

// FileWriteOutcome is what a write did. Conflict: nothing was written, as what is at Path is not
// what the write expected; Etag is then what is there, empty with Gone for nothing. Created: the
// write made the file.
type FileWriteOutcome struct {
	Path                    string
	Etag                    string
	Size                    int64
	Conflict, Gone, Created bool
}

// FileWriter writes for file.write (api.Filesystem.WriteAnywhere): symlinks resolved, refused in
// Code Foundry's own data. A refusal is InvalidArgument. LookAnywhere is what a write of path
// would find, writing nothing: its etag, or Gone.
type FileWriter interface {
	WriteAnywhere(ctx context.Context, w FileWrite) (FileWriteOutcome, error)
	LookAnywhere(ctx context.Context, path string) (FileWriteOutcome, error)
}

// FileWriteDeps are RegisterFileWrite's dependencies.
type FileWriteDeps struct {
	// Files writes. Nil: file.write fails with Unimplemented.
	Files FileWriter
	// Unsaved holds the user's unsaved text (commands_file_unsaved.go). Nil: file.edit and
	// file.discard fail with Unimplemented, and file.write saves none.
	Unsaved UnsavedTexts
	// Layout holds the File tabs, and in them the requests to edit a file that a save answers
	// (commands_file_ask.go). Nil: a save answers none.
	Layout layoutstore.Store
	// Thread tells the thread that asked that its file was saved. Nil: none is told.
	Thread ThreadSender
	// Dialogs show the Mac's save dialog for --save-as in the window in front, which Emitter
	// tells (commands_file_save_as.go). Nil: --save-as fails, as with no window open.
	Dialogs SaveDialogs
	Emitter Emitter
	// SaveWait is how long --save-as waits for a place to be picked. Zero: pageapi.UserWait.
	SaveWait time.Duration
}

// RegisterFileWrite registers file.write, and file.edit, file.discard and file.unsaved, and
// file.picked, the window's answer to the save dialog of file.write --save-as.
func RegisterFileWrite(r *Registry, d FileWriteDeps) error {
	return r.RegisterAll(append([]Command{d.picked(), {
		Name: "file.write",
		// What cmd+S and the palette show: in the app, a key saves the File tab in front, which
		// the window does itself (keys/bindings.ts), and a call with a path is the window's save.
		Title: "Save File",
		Description: fmt.Sprintf("Write a file, anywhere you can but in Code Foundry's own data, as --text or as --contents in base64, at most %d MiB. "+
			"A file that is there is replaced only with --etag, its etag from file.stat or file.read: refused if it changed since, and without --etag the answer has the etag it has now. "+
			"With --create, refused if anything is there. Asks nobody. Prints the path it wrote. "+
			"Without text it saves what the user typed in the app's editor and did not save: only the app's window does that (cmd+S in a File tab), and a plugin's view of the file's own File tab. "+
			"With --save-as the user picks the place in the Mac's save dialog, which opens in the path's folder with its name filled in, and asks them before it replaces a file: "+
			"it shows in the app's window in front, and waits for them. If they close it, the call fails as declined and nothing is written.", MaxWriteBytes>>20),
		Category:    "View",
		Keybindings: []string{"cmd+s"},
		NoIndex:     true,
		JSON:        reflect.TypeFor[pageapi.FileWritten](),
		Args: []ArgSpec{
			{Name: "path", Type: Path, Required: true, Positional: true,
				Description: "The file: absolute, ~/…, or relative to --base (from the CLI: the current directory), in a folder that exists. A symlink is written through"},
			{Name: "base", Type: Path, Description: "The folder a relative path starts from"},
			{Name: "text", Type: String, FileOrStdin: true, ShowSize: true, Description: "What the file is to hold, as text" + FileInput},
			{Name: "contents", Type: String, FileOrStdin: true, ShowSize: true, Description: "What the file is to hold, as base64, for bytes that are not text" + FileInput},
			{Name: "etag", Type: String, Description: "The etag of the file that is there (file.stat, file.read): it is replaced only while it has this one"},
			{Name: "create", Type: Bool, Description: "Make a new file: refused if anything is at the path"},
			{Name: "save-as", Type: Bool, Description: "Let the user pick the place in the Mac's save dialog, in the app's window in front: the path is where it opens and the name it suggests. Not from a thread"},
			// The window and the view of the file's own tab answer a request (save, mayHoldText).
			{Name: "tell", Type: String, Description: "Without text: the request to edit the file (file.open --edit, its id) whose thread to tell that it was saved, once the save stood; the request then ends"},
			{Name: "saved", Type: Bool, Description: "With tell: write nothing, as the user saved the file already since the request, and tell only while the file is still what that save left"},
		},
		Run: d.run,
	}}, d.unsavedCommands()...)...)
}

func (d FileWriteDeps) run(ctx context.Context, uctx Context, a Args) (Result, error) {
	if d.Files == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("no file writes here"))
	}
	if a.Bool("save-as") {
		return d.saveAs(ctx, uctx, a)
	}
	if !a.Given("text") && !a.Blank("text") && !a.Given("contents") && !a.Blank("contents") {
		return d.save(ctx, uctx, a)
	}
	if a.Given("tell") || a.Bool("saved") {
		return Result{}, InvalidArg("tell", "answers a request to edit the file with what the user typed in the app's editor, so it goes without text or contents")
	}
	contents, err := writeContents(a)
	if err != nil {
		return Result{}, err
	}
	w := FileWrite{Path: a.Path("path"), Contents: contents, Etag: strings.TrimSpace(a.String("etag")), Create: a.Bool("create")}
	if w.Etag != "" && w.Create {
		return Result{}, InvalidArg("create", "an etag names the file that is there, and create says that none is: pass one of the two")
	}
	asked := w
	// Without an etag nothing that is there is replaced, as with create.
	w.Create = w.Etag == ""
	out, err := d.Files.WriteAnywhere(ctx, w)
	if err != nil {
		return Result{}, writeRefusal(err)
	}
	if out.Conflict {
		return Result{}, Failed(&pageapi.Error{Code: pageapi.Changed, Err: errors.New(writeConflict(asked, out))})
	}
	verb := "replaced"
	if w.Create {
		verb = "made"
	}
	msg := fmt.Sprintf("%s %s (%s)", verb, out.Path, byteSize(int(out.Size)))
	held := d.Unsaved != nil && d.Unsaved.Has(fsx.RealPath(out.Path))
	if held {
		// The user sees the file change under what they typed, and keeps it (file.edit).
		msg += "; the user has unsaved text of it in the app, which they now see as changed on disk"
	}
	return Result{
		Message: msg,
		JSON:    pageapi.FileWritten{Path: out.Path, Etag: out.Etag, Size: int(out.Size), Created: w.Create, Unsaved: held},
	}, nil
}

// save is file.write without text: the window, or a plugin's view of the file's own File tab,
// saves the unsaved text it handed in. It replaces the file the text was typed over, unless --etag
// names the one that is there now (the user said to overwrite it) or --create says that none is.
func (d FileWriteDeps) save(ctx context.Context, uctx Context, a Args) (Result, error) {
	p := a.Path("path")
	real := fsx.RealPath(p)
	if uctx.ViewFile != "" && !mayHoldText(uctx, real) {
		return Result{}, notTheirs(uctx, "file.write without text saves", p)
	}
	if !mayHoldText(uctx, real) || d.Unsaved == nil {
		return Result{}, InvalidArg("text", "needs what the file is to hold: --text, or --contents in base64 for bytes. "+
			"Without either it saves what the user typed in the app's editor and did not save, which is theirs alone: only the app's window and a plugin's view of the file's own File tab do that")
	}
	tell := strings.TrimSpace(a.String("tell"))
	if a.Bool("saved") {
		return d.tellSaved(ctx, p, real, tell)
	}
	t, ok := d.Unsaved.Get(real)
	if !ok {
		return Result{}, Failed(&pageapi.Error{Code: pageapi.Changed, Err: fmt.Errorf("%s has no unsaved text: it was saved or dropped since, or Code Foundry restarted. Nothing was written", p)})
	}
	w := FileWrite{Path: p, Contents: []byte(t.Text), Etag: strings.TrimSpace(a.String("etag")), Create: a.Bool("create")}
	if w.Etag != "" && w.Create {
		return Result{}, InvalidArg("create", "an etag names the file that is there, and create says that none is: pass one of the two")
	}
	if w.Etag == "" && !w.Create {
		w.Etag, w.Create = t.Base, t.Base == ""
	}
	// Looked at before the write: a request that comes while it runs is not answered by it.
	asks := d.asks(real)
	out, err := d.Files.WriteAnywhere(ctx, w)
	if err != nil {
		return Result{}, writeRefusal(err)
	}
	if out.Conflict {
		return Result{}, Failed(&pageapi.Error{Code: pageapi.Changed, Err: errors.New(saveConflict(w, out))})
	}
	held := d.Unsaved.Saved(real, t.Etag, out.Etag)
	msg := fmt.Sprintf("saved %s (%s)", out.Path, byteSize(int(out.Size)))
	if held {
		msg += "; newer unsaved text came in meanwhile, and is held"
	}
	res := Result{Message: msg, JSON: pageapi.FileWritten{Path: out.Path, Etag: out.Etag, Size: int(out.Size), Created: w.Create, Unsaved: held}}
	return d.answer(ctx, res, asks, tell, out.Etag), nil
}

// tellSaved is file.write --saved: nothing is written, as the user saved the file since the
// request, and the request's thread is told while the file is still what that save left.
func (d FileWriteDeps) tellSaved(ctx context.Context, p, real, tell string) (Result, error) {
	if tell == "" {
		return Result{}, InvalidArg("saved", "goes with tell, the request whose thread is told")
	}
	asks := d.asks(real)
	var saved string
	for _, k := range asks {
		if k.id == tell {
			saved = k.saved
		}
	}
	now, err := d.Files.LookAnywhere(ctx, p)
	if err != nil {
		return Result{}, writeRefusal(err)
	}
	if saved == "" || now.Gone || now.Etag != saved {
		return Result{}, Failed(&pageapi.Error{Code: pageapi.Changed, Err: fmt.Errorf("%s is not as the user's save left it, so nothing was told", p)})
	}
	res := Result{Message: fmt.Sprintf("%s is saved (%s)", now.Path, byteSize(int(now.Size))), JSON: pageapi.FileWritten{Path: now.Path, Etag: now.Etag, Size: int(now.Size)}}
	return d.answer(ctx, res, asks, tell, now.Etag), nil
}

// saveConflict says why the unsaved text was not written, and what to pass to write it after all.
func saveConflict(w FileWrite, found FileWriteOutcome) string {
	switch {
	case found.Gone && w.Create:
		return fmt.Sprintf("%s is there now, and the unsaved text was not written", found.Path)
	case found.Gone:
		return fmt.Sprintf("nothing is at %s now, so the unsaved text was not written: pass create to make the file again", found.Path)
	case w.Create:
		return fmt.Sprintf("%s is there now, so the unsaved text was not written: pass etag %s, which it has now, to replace it", found.Path, found.Etag)
	}
	return fmt.Sprintf("%s changed since the unsaved text was typed over it, so nothing was written: pass etag %s, which it has now, to replace it", found.Path, found.Etag)
}

// writeConflict says why nothing was written, and what to pass to write it after all.
func writeConflict(asked FileWrite, found FileWriteOutcome) string {
	switch {
	case asked.Etag != "" && found.Gone:
		return fmt.Sprintf("nothing is at %s now, so nothing was written: to make the file again, leave the etag out", found.Path)
	case asked.Etag != "":
		return fmt.Sprintf("%s changed since that etag, so nothing was written: read it again, and pass its etag now, %s, to replace it", found.Path, found.Etag)
	case found.Gone:
		// Something there that is no file to replace, such as a link leading nowhere.
		return fmt.Sprintf("%s is there already, and nothing was written", found.Path)
	case asked.Create:
		return fmt.Sprintf("%s is there already, so create wrote nothing: its etag is %s", found.Path, found.Etag)
	}
	return fmt.Sprintf("%s is there already, so nothing was written: to replace it, pass etag %s, which it has now", found.Path, found.Etag)
}

// writeContents is --text or --contents, exactly one, within MaxWriteBytes. An empty text is a
// value: an empty file.
func writeContents(a Args) ([]byte, error) {
	var b []byte
	switch text, enc := a.Given("text") || a.Blank("text"), a.Given("contents") || a.Blank("contents"); {
	case text && enc:
		return nil, InvalidArg("contents", "pass what the file holds once: --text or --contents")
	case text:
		b = []byte(a.String("text"))
	case enc:
		if n := base64.StdEncoding.DecodedLen(len(a.String("contents"))); n > MaxWriteBytes+2 {
			return nil, InvalidArg("contents", "%s, at most %s", byteSize(n), byteSize(MaxWriteBytes))
		}
		var err error
		if b, err = base64.StdEncoding.DecodeString(a.String("contents")); err != nil {
			return nil, InvalidArg("contents", "is not base64: %v", err)
		}
	default:
		return nil, InvalidArg("text", "needs what the file is to hold: --text, or --contents in base64 for bytes")
	}
	if len(b) > MaxWriteBytes {
		return nil, InvalidArg("text", "%s, at most %s", byteSize(len(b)), byteSize(MaxWriteBytes))
	}
	return b, nil
}

// writeRefusal is the writer's refusal as the path's error.
func writeRefusal(err error) error {
	var ce *connect.Error
	if errors.As(err, &ce) && ce.Code() == connect.CodeInvalidArgument {
		return InvalidArg("path", "%s", strings.TrimPrefix(ce.Message(), "invalid argument: "))
	}
	return err
}
