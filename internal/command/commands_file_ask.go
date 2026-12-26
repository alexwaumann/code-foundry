package command

import (
	"context"
	"errors"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The requests to edit a file (file.open --edit) that a save of the user's answers. A request
// lives in its File tab's params (fileAskParams), in the daemon's layout, so whichever tab or
// window saves the file, the save is recorded on every request for it (askSaved). The thread
// that asked is told only when the user says so, by Save and tell thread: file.write without text
// and with --tell. It hears that the file was saved, and nothing from it.

// UntoldWarning starts the warning of a save that stood when the thread was not told after all,
// and why follows it (gui/frontend/src/api/unsaved.ts reads it).
const UntoldWarning = "the thread that asked was not told: "

// ThreadSender sends a thread a message as the user (ThreadBackend.Send).
type ThreadSender interface {
	Send(context.Context, SendThreadMessageParams) (*v1.ThreadItem, error)
}

// fileAsk is a request standing in a File tab.
type fileAsk struct {
	// tab is the File tab's id; id the request's own (askId).
	tab, id string
	// thread asked; path, project and base are the tab's, the file as the user sees it.
	thread, path, project, base string
	// saved is the file as a save of the user's left it since the request; "" for none.
	saved string
}

// asks are the requests standing in File tabs of the file at real (its links resolved), in
// every space.
func (d FileWriteDeps) asks(real string) []fileAsk {
	if d.Layout == nil {
		return nil
	}
	var out []fileAsk
	for _, sp := range d.Layout.Snapshot().State.Spaces {
		for _, p := range core.Panes(sp.Root) {
			for _, tb := range p.Tabs {
				q := tb.Params
				if tb.Kind != "file" || q["askId"] == "" || q["asker"] == "" || fsx.RealPath(q["path"]) != real {
					continue
				}
				out = append(out, fileAsk{tab: tb.ID, id: q["askId"], thread: q["asker"], path: q["path"], project: q["project"], base: q["base"], saved: q["askSaved"]})
			}
		}
	}
	return out
}

// answer records a save that left the file at etag on its requests (asks), and with tell (a
// request's id) tells that request's thread and ends it: the request ends first, so nothing is
// told twice. A thread that was not told is res's warning (UntoldWarning).
func (d FileWriteDeps) answer(ctx context.Context, res Result, asks []fileAsk, tell, etag string) Result {
	op := &core.AskSaved{Saved: map[string]string{}, Etag: etag, Ends: map[string]string{}}
	var told *fileAsk
	for i, k := range asks {
		if tell != "" && k.id == tell {
			told = &asks[i]
			op.Ends[k.tab] = k.id
			continue
		}
		op.Saved[k.tab] = k.id
	}
	if len(asks) > 0 {
		if c, err := d.Layout.Apply(ctx, op, layoutstore.ApplyOptions{KeepFocus: true}); err == nil && c.Changed {
			res.LayoutRevision = int64(c.Rev)
		}
	}
	switch {
	case tell == "":
		return res
	case told == nil:
		return untold(res, "its request to edit the file had ended")
	case d.Thread == nil:
		return untold(res, "this daemon sends no messages")
	}
	_, err := d.Thread.Send(ctx, SendThreadMessageParams{ThreadID: told.thread, Text: savedMessage(*told)})
	if r, ok := removedFrom(err); ok {
		return untold(res, removedLine(r))
	}
	var ce *connect.Error
	if errors.As(err, &ce) {
		return untold(res, ce.Message())
	}
	if err != nil {
		return untold(res, err.Error())
	}
	return res
}

// untold is res with the warning that the thread was not told, and why: also in its JSON, since
// a page is given that alone.
func untold(res Result, why string) Result {
	res.Warnings = append(res.Warnings, UntoldWarning+why)
	if w, ok := res.JSON.(pageapi.FileWritten); ok {
		w.Untold = why
		res.JSON = w
	}
	return res
}

// savedMessage is what the thread is told: the path as the user sees it, relative to the tab's
// checkout when it has a project, nothing from the file, and not to go and read it.
func savedMessage(k fileAsk) string {
	shown := tildePath(k.path)
	if root := strings.TrimRight(k.base, "/"); k.project != "" && root != "" {
		if rel, ok := strings.CutPrefix(k.path, root+"/"); ok {
			shown = rel
		}
	}
	return "I saved " + shown + ". Continue without reading its values."
}
