package command

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"connectrpc.com/connect"
)

// What page.export writes with: the File tab's writer, inside a folder, and a question before it
// replaces a file, bound to that file.

// ExportTarget is what is at a page.export path: Path, absolute, and the file there, if any.
type ExportTarget struct {
	Path             string
	Exists           bool
	Size, ModifiedAt int64
}

// ExportWrite is one page.export write: Rel inside Dir. Replace is the file the user agreed to
// replace (nil: make a new file only); Force replaces whatever is there. Max, when set, is the
// most Contents may be in place of what the File tab writes.
type ExportWrite struct {
	Dir, Rel string
	Contents []byte
	Replace  *ExportTarget
	Force    bool
	Max      int
}

// FileExporter writes inside a folder with the File tab's writer (Filesystem.ExportTarget
// and ExportFile): never outside dir, symlinks resolved, nor into what the writer protects
// or the preview's guarded folders. A refusal is InvalidArgument.
type FileExporter interface {
	ExportTarget(ctx context.Context, dir, rel string) (ExportTarget, error)
	// ExportFile writes, or answers conflict with nothing written when the file is not what
	// w expects (there now without Replace, or changed since).
	ExportFile(ctx context.Context, w ExportWrite) (written ExportTarget, conflict bool, err error)
}

// exportReplacesArg is what the confirmation binds: the file the user agreed to replace.
var exportReplacesArg = ArgSpec{Name: "replaces", Type: String, Internal: ForQuestion,
	Description: "The file the user was asked to replace: it refuses if that file changed by then. --yes alone replaces what is there"}

// noFileExports is PageExportDeps.Files when nothing backs it.
type noFileExports struct{}

func (noFileExports) ExportTarget(context.Context, string, string) (ExportTarget, error) {
	return ExportTarget{}, connect.NewError(connect.CodeUnimplemented, errors.New("no file exports here"))
}

func (noFileExports) ExportFile(context.Context, ExportWrite) (ExportTarget, bool, error) {
	return ExportTarget{}, false, connect.NewError(connect.CodeUnimplemented, errors.New("no file exports here"))
}

// exportStamp binds a yes to the file it named: its size and modification time.
func exportStamp(t ExportTarget) string {
	return strconv.FormatInt(t.Size, 10) + ":" + strconv.FormatInt(t.ModifiedAt, 10)
}

func parseExportStamp(s string) (size, modified int64, ok bool) {
	a, b, found := strings.Cut(s, ":")
	size, err1 := strconv.ParseInt(a, 10, 64)
	modified, err2 := strconv.ParseInt(b, 10, 64)
	return size, modified, found && err1 == nil && err2 == nil
}

// byteSize is a byte count for people: "812 bytes", "12.4 KiB", "11.4 MiB".
func byteSize(n int) string {
	if n < 1024 {
		if n == 1 {
			return "1 byte"
		}
		return strconv.Itoa(n) + " bytes"
	}
	f, unit := float64(n)/1024, "KiB"
	for _, u := range []string{"MiB", "GiB"} {
		if f < 1024 {
			break
		}
		f, unit = f/1024, u
	}
	return strconv.FormatFloat(f, 'f', 1, 64) + " " + unit
}
