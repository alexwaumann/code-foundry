package threadtest

import (
	"context"
	"fmt"
	"path/filepath"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// AttachArtifact records "AttachArtifact <id> <path>" and appends a card with the first path as
// given (relative to the thread's worktree path when inside it), for an artifact "a-<n>" that no
// store has. The real one checks the files; it never reuses a card.
func (f *Fake) AttachArtifact(_ context.Context, id string, o thread.AttachOptions) (thread.Attached, error) {
	kind, err := artifact.KindOf(o.Files)
	if err != nil {
		return thread.Attached{}, err
	}
	path := o.Files[0]
	return f.addHTML("AttachArtifact "+id+" "+path, id, func(s thread.Thread, n int) (*thread.HTMLPage, *artifact.Artifact) {
		a := &artifact.Artifact{ID: fmt.Sprintf("a-%d", n), Kind: kind, GivenTitle: o.Title, FileTitle: filepath.Base(path), Files: o.Files,
			Links: []artifact.Link{{ThreadID: id, Source: artifact.Attached}}}
		card := &thread.HTMLPage{Path: path, Title: o.Title, BaseDir: s.WorktreePath, Artifact: a.ID, ArtifactKind: kind}
		if rel, err := filepath.Rel(s.WorktreePath, path); s.WorktreePath != "" && err == nil && filepath.IsLocal(rel) {
			card.Path = filepath.ToSlash(rel)
		}
		return card, a
	})
}

// ShowVisual records "ShowVisual <id>" and appends the visual.
func (f *Fake) ShowVisual(_ context.Context, id, markup, title string) (thread.Item, error) {
	res, err := f.addHTML("ShowVisual "+id, id, func(thread.Thread, int) (*thread.HTMLPage, *artifact.Artifact) {
		return &thread.HTMLPage{Markup: markup, Title: title}, nil
	})
	return res.Item, err
}

func (f *Fake) addHTML(call, id string, build func(s thread.Thread, n int) (*thread.HTMLPage, *artifact.Artifact)) (thread.Attached, error) {
	f.mu.Lock()
	if err := f.record(call); err != nil {
		f.mu.Unlock()
		return thread.Attached{}, err
	}
	s, err := f.get(id)
	if err != nil {
		f.mu.Unlock()
		return thread.Attached{}, err
	}
	f.next++
	page, a := build(s, f.next)
	it, ev := f.appendItem(id, thread.Item{ID: fmt.Sprintf("html-%d", f.next), Kind: thread.KindHTML, HTML: page})
	f.mu.Unlock()
	bus.Publish(f.bus, ev)
	return thread.Attached{Item: it, Artifact: a, Linked: a != nil}, nil
}
