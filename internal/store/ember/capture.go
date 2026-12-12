package ember

import (
	"cmp"
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Keep the comparison's own list and 1 MiB side limits. Bound the extra
// work done at completion independently of how many paths git reports.
const (
	captureTimeout = 5 * time.Second
	captureFiles   = 128
	captureBytes   = 8 << 20
)

type capture struct {
	Version
	comparison project.WorktreeCompare
	sides      map[string]project.CompareSides
}

func (c *capture) warn(reason string) {
	c.Warning = strings.TrimSpace(c.Warning + " " + reason)
}

func (c *capture) unavailable(reason string) {
	c.warn(reason)
	c.comparison = project.WorktreeCompare{Error: reason}
	c.sides = nil
}

func reviewImage(f project.CompareChange) bool {
	if !f.Submodule {
		switch strings.ToLower(filepath.Ext(f.Path)) {
		case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif":
			return true
		}
	}
	return false
}

// Only an explicit completion may read a live working tree. A later edit of
// a finished task cannot establish what the checkout looked like at completion.
func (s *Store) captureTask(t Task, threads *thread.Snapshot, completed bool) capture {
	c := capture{Version: Version{TaskID: t.ID, UpdatedAtMs: t.UpdatedAt.UnixMilli(), Title: t.Title, Outcome: t.Outcome, Branch: t.Branch}}
	if !completed {
		c.unavailable("Task details changed without a new completion. No files were captured.")
		return c
	}
	w, ok := threads.Thread(t.ThreadID)
	if t.ThreadID == "" || !ok || w.Kind == thread.KindResident {
		c.unavailable("No worker was available at completion.")
		return c
	}
	if c.Outcome == "" && t.Thread != nil && t.Thread.Report.Status == thread.ReportDone {
		c.Outcome = t.Thread.Report.Summary
	}
	c.Branch = cmp.Or(c.Branch, w.Branch)
	if w.ProjectID == "" || w.WorktreePath == "" || s.opts.Projects == nil {
		c.unavailable("The worker had no primary project checkout to compare.")
		return c
	}
	for id, path := range w.CheckoutPaths {
		if id != w.ProjectID && path != "" {
			c.warn("Only the worker’s primary checkout was captured.")
			break
		}
	}
	ctx, cancel := context.WithTimeout(s.ctx, captureTimeout)
	defer cancel()
	p := s.opts.Projects
	branch, err := p.CheckoutBranch(ctx, w.ProjectID, w.WorktreePath)
	if err != nil {
		c.unavailable("The worker’s Git checkout was unavailable at completion.")
		return c
	}
	if c.Branch != "" && branch != c.Branch {
		c.unavailable("The worker’s checkout was no longer on the recorded branch.")
		return c
	}
	c.Branch = branch
	req := project.CompareRequest{ProjectID: w.ProjectID, Path: w.WorktreePath,
		Base: project.DiffSource{Kind: project.SourceMergeBase}, Head: project.DiffSource{Kind: project.SourceWorkingTree}}
	list, err := p.CompareWorktree(ctx, req)
	if err != nil || list.Error != "" || list.Base.SHA == "" {
		c.unavailable(cmp.Or(list.Error, "The worker’s changes could not be compared at completion."))
		return c
	}
	list.Head.Label = "Saved working tree"
	c.comparison = list
	if list.Truncated || list.SkippedNames > 0 {
		c.warn("The comparison omitted some file names.")
	}
	c.readFiles(ctx, p, req)
	// A checkout switch can race the comparison. Recheck against Git, not
	// the last status event. Never serve a mix of different branches.
	if after, err := p.CheckoutBranch(ctx, w.ProjectID, w.WorktreePath); err != nil || after != branch {
		c.unavailable("The worker’s branch changed or could not be verified during capture.")
	}
	return c
}

func (c *capture) readFiles(ctx context.Context, p Projects, req project.CompareRequest) {
	// Leave time for the final branch check, even for very large changes.
	deadline, _ := ctx.Deadline()
	ctx, cancel := context.WithDeadline(ctx, deadline.Add(-time.Second))
	defer cancel()
	c.sides = make(map[string]project.CompareSides)
	file := project.CompareFileRequest{ProjectID: req.ProjectID, Path: req.Path,
		Base: project.DiffSource{Kind: project.SourceRef, Ref: c.comparison.Base.SHA}, Head: req.Head}
	budget, remaining, partial := captureBytes, captureFiles, 0
	// Capture screenshots first without changing the file list's order.
	for _, images := range []bool{true, false} {
		for _, f := range c.comparison.Files {
			if reviewImage(f) != images {
				continue
			}
			if remaining == 0 || budget == 0 || ctx.Err() != nil || (f.Binary && !images) {
				partial++
				continue
			}
			remaining--
			file.File, file.OldPath = f.Path, f.OldPath
			d, err := p.CompareFile(ctx, file)
			if err != nil || d.Error != "" || (!d.Old.Present && !d.New.Present) {
				partial++
				continue
			}
			for _, side := range []*project.FileVersion{&d.Old, &d.New} {
				if side.Binary && (!images || side.Truncated) {
					side.Contents = nil
					side.Truncated = true
				}
			}
			size := len(d.Old.Contents) + len(d.New.Contents)
			if size > budget {
				partial++
				continue
			}
			if d.Old.Truncated || d.New.Truncated {
				partial++
			}
			budget -= size
			c.sides[f.Path] = d
		}
	}
	if partial > 0 {
		c.warn(fmt.Sprintf("Files with incomplete or unavailable contents: %d.", partial))
	}
}
