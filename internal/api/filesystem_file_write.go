package api

import (
	"context"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
)

var _ command.FileWriter = (*Filesystem)(nil)

// WriteAnywhere writes file.write's file with the File tab's writer, which it shares so that two
// writes of one file are one after the other: anywhere the user can, but Code Foundry's own data
// (preview.Grants.KeptFromThreads), symlinks resolved, by etag. A page that writes may show the
// checkout too, so it returns once that has the file. Not an RPC: the command writes by calling it.
func (h *Filesystem) WriteAnywhere(ctx context.Context, w command.FileWrite) (command.FileWriteOutcome, error) {
	res, shown, err := h.write(fsx.WriteRequest{Path: w.Path, Contents: w.Contents, Etag: w.Etag, Create: w.Create, Force: w.Force, Anywhere: true})
	if err != nil {
		return command.FileWriteOutcome{}, fileError(err)
	}
	if shown != nil {
		select {
		case <-shown:
		case <-ctx.Done():
		case <-time.After(gitops.SettleTimeout): // then it comes by itself
		}
	}
	return command.FileWriteOutcome{Path: res.Path, Etag: res.Etag, Size: res.Size, Conflict: res.Conflict, Gone: res.NotFound, Created: res.Created}, nil
}

// LookAnywhere is what WriteAnywhere would find at path, writing nothing.
func (h *Filesystem) LookAnywhere(_ context.Context, path string) (command.FileWriteOutcome, error) {
	res, err := h.writer.Lookup(fsx.WriteRequest{Path: path, Anywhere: true})
	if err != nil {
		return command.FileWriteOutcome{}, fileError(err)
	}
	return command.FileWriteOutcome{Path: res.Path, Etag: res.Etag, Size: res.Size, Gone: res.NotFound}, nil
}
