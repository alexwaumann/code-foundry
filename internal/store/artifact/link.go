package artifact

import (
	"context"
	"fmt"
	"slices"
)

// Links go up as a pull request's do (internal/store/thread/prlink_children.go): what a thread
// links, each thread above it in the CreatedBy chain links too, through its direct child. A copy
// stays when the child is removed, a fork inherits nothing, and a link that a thread has stays
// as it is.
//
// What pull requests do not have is a link that is taken off by hand. It is kept as Off, and only
// that thread's own edit, the user, or thread.artifact.link puts it back: not another attach or
// open, and not a child.

// relinks reports whether a link made for this reason puts back one that was taken off.
func relinks(why Source) bool { return why == Edited || why == ByUser || why == Manual }

// link links the artifact id to the thread and, if that is new to it, to those above it.
func (d *draft) link(id, threadID string, why Source) bool {
	if !d.linkOne(id, Link{ThreadID: threadID, Source: why, LinkedAt: d.now}) {
		return false
	}
	seen := map[string]bool{threadID: true}
	for child := threadID; ; {
		t, ok := d.s.o.Thread(child)
		up := t.CreatedBy
		if !ok || up == "" || seen[up] {
			return true
		}
		if _, ok := d.s.o.Thread(up); !ok {
			return true // its creator is gone, and the chain ends
		}
		seen[up] = true
		d.linkOne(id, Link{ThreadID: up, Source: FromChild, ViaThreadID: child, LinkedAt: d.now})
		child = up
	}
}

// linkOne gives the artifact the link and reports whether that changed anything.
func (d *draft) linkOne(id string, l Link) bool {
	a := d.recs[id]
	if a == nil {
		return false
	}
	i := slices.IndexFunc(a.Links, func(x Link) bool { return x.ThreadID == l.ThreadID })
	if i >= 0 && (!a.Links[i].Off || !relinks(l.Source)) {
		return false
	}
	a = d.edit(id)
	if i >= 0 {
		a.Links = slices.Delete(a.Links, i, i+1)
	}
	a.Links = append(a.Links, l)
	return true
}

// Link links the artifact to the thread, or with linked false takes it off that thread. changed is
// false if that is how it was. The threads above keep their own links.
func (s *Store) Link(ctx context.Context, id, threadID string, why Source, linked bool) (a *Artifact, changed bool, err error) {
	err = s.change(ctx, func(d *draft) error {
		a := d.recs[id]
		if a == nil {
			return unknown(id)
		}
		if _, ok := s.o.Thread(threadID); !ok {
			return fmt.Errorf("%w: no thread %s", ErrNotFound, threadID)
		}
		if linked {
			changed = d.link(id, threadID, why)
			return nil
		}
		i := slices.IndexFunc(a.Links, func(l Link) bool { return l.ThreadID == threadID && !l.Off })
		if i < 0 {
			return nil
		}
		d.edit(id).Links[i].Off = true
		changed = true
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	a, err = s.Get(id)
	return a, changed, err
}

// Opened links the artifacts that the file at path is of to the thread it was opened from. A page
// or a document in a thread's folder of artifacts is made one, since it was written there to be
// seen. Any other file stays none.
func (s *Store) Opened(ctx context.Context, threadID, path string, why Source) {
	if threadID == "" {
		return
	}
	found := s.Find(path)
	if kind, err := KindOf([]string{path}); len(found) == 0 && err == nil && kind != Images && s.inThreadFolder(path) {
		if _, _, err := s.Attach(ctx, threadID, why, Attachment{Files: []string{path}}); err != nil {
			s.o.Log.Debug("a file in the artifacts folder was opened and is no artifact", "thread", threadID, "path", path, "err", err)
		}
		return
	}
	if len(found) == 0 {
		return
	}
	err := s.change(ctx, func(d *draft) error {
		if _, ok := s.o.Thread(threadID); !ok {
			return nil
		}
		for _, a := range found {
			d.link(a.ID, threadID, why)
		}
		return nil
	})
	if err != nil {
		s.o.Log.Warn("link an artifact that was opened", "thread", threadID, "path", path, "err", err)
	}
}
