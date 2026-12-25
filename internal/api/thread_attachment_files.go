package api

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// A page or a thread that names a file to attach (thread.send, thread.new, composer.stage,
// composer.open) gets no file into a message that it could not read itself: the daemon reads
// the file as file.read reads one for them, so keys and Code Foundry's own data are refused, by
// the file that was opened. A file the app staged already is itself, as for every caller, and
// one of Ember's chat is kept from those that its chat is kept from (keepChatAttachment). What
// the user attaches, in a window or from their own terminal, is read as the daemon's user.

// WithFiles is the reader of files that a page or a thread attaches by path: the one that
// file.read reads with for them (preview.PageFiles). Without one, they attach nothing by path.
func (h *Thread) WithFiles(r *fsx.Reader) *Thread {
	h.files = r
	return h
}

// openerFor is how a file that the command of ctx attaches by path is opened: nil (as the
// daemon's user) for the user, else through files.
func (h *Thread) openerFor(ctx context.Context) thread.Opener {
	if by := askerOf(ctx); !by.Agent && !by.Outside {
		return nil
	}
	files := h.files
	return func(path string) (*os.File, error) {
		if files == nil {
			return nil, fmt.Errorf("%w: attachment %q: no file is read for a page or a thread here", thread.ErrFailedPrecondition, path)
		}
		f, c, err := files.Open(path)
		switch {
		case errors.Is(err, fsx.ErrRefused):
			return nil, fmt.Errorf("%w: attachment %q: keys and Code Foundry's own data may not be read", thread.ErrInvalidArgument, path)
		case errors.Is(err, fsx.ErrInvalidArgument):
			// Outside the home folder and the temp folders, or no regular file.
			return nil, fmt.Errorf("%w: attachment %s", thread.ErrInvalidArgument, strings.TrimPrefix(err.Error(), fsx.ErrInvalidArgument.Error()+": "))
		case err != nil:
			return nil, err
		case c.NotFound:
			return nil, fs.ErrNotExist
		case c.IsDir:
			return nil, fmt.Errorf("%w: attachment %q is a directory", thread.ErrInvalidArgument, path)
		}
		return f, nil
	}
}
