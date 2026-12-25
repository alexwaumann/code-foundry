package command

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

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
// makes a new one. Without either, a file that is there is not replaced.
type FileWrite struct {
	Path     string
	Contents []byte
	Etag     string
	Create   bool
}

// FileWriteOutcome is what a write did. Conflict: nothing was written, as what is at Path is not
// what the write expected; Etag is then what is there, empty with Gone for nothing.
type FileWriteOutcome struct {
	Path           string
	Etag           string
	Size           int64
	Conflict, Gone bool
}

// FileWriter writes for file.write (api.Filesystem.WriteAnywhere): symlinks resolved, refused in
// Code Foundry's own data. A refusal is InvalidArgument.
type FileWriter interface {
	WriteAnywhere(ctx context.Context, w FileWrite) (FileWriteOutcome, error)
}

// FileWriteDeps are RegisterFileWrite's dependencies.
type FileWriteDeps struct {
	// Files writes. Nil: file.write fails with Unimplemented.
	Files FileWriter
}

// RegisterFileWrite registers file.write.
func RegisterFileWrite(r *Registry, d FileWriteDeps) error {
	return r.RegisterAll(Command{
		Name:  "file.write",
		Title: "Write File",
		Description: fmt.Sprintf("Write a file, anywhere you can but in Code Foundry's own data, as --text or as --contents in base64, at most %d MiB. "+
			"A file that is there is replaced only with --etag, its etag from file.stat (data read file.stat) or file.read: refused if it changed since, and without --etag the answer has the etag it has now. "+
			"With --create, refused if anything is there. Asks nobody. Prints the path it wrote.", MaxWriteBytes>>20),
		Category:     "View",
		NoPalette:    true,
		NoKeybinding: true,
		NoIndex:      true,
		JSON:         reflect.TypeFor[pageapi.FileWritten](),
		Args: []ArgSpec{
			{Name: "path", Type: Path, Required: true, Positional: true,
				Description: "The file: absolute, ~/…, or relative to --base (from the CLI: the current directory), in a folder that exists. A symlink is written through"},
			{Name: "base", Type: Path, Description: "The folder a relative path starts from"},
			{Name: "text", Type: String, FileOrStdin: true, ShowSize: true, Description: "What the file is to hold, as text" + FileInput},
			{Name: "contents", Type: String, FileOrStdin: true, ShowSize: true, Description: "What the file is to hold, as base64, for bytes that are not text" + FileInput},
			{Name: "etag", Type: String, Description: "The etag of the file that is there (data read file.stat, file.read): it is replaced only while it has this one"},
			{Name: "create", Type: Bool, Description: "Make a new file: refused if anything is at the path"},
		},
		Run: d.run,
	})
}

func (d FileWriteDeps) run(ctx context.Context, _ Context, a Args) (Result, error) {
	if d.Files == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("no file writes here"))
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
	return Result{
		Message: fmt.Sprintf("%s %s (%s)", verb, out.Path, byteSize(int(out.Size))),
		JSON:    pageapi.FileWritten{Path: out.Path, Etag: out.Etag, Size: int(out.Size), Created: w.Create},
	}, nil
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
