package pageop

import (
	"context"
	"os"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.FileStat, fileStat{d}) })
}

// fileStat is what is at a path.
type fileStat struct{ Deps }

// Normalize also gives the path the disk's own spelling, so that pages who spell it
// otherwise share a watch. A path through a symlink is another path: the link can change.
func (p fileStat) Normalize(a *pageapi.FileTarget) error {
	if err := p.fileTarget(a); err != nil {
		return err
	}
	a.Path = fsx.OnDiskPath(a.Path)
	return nil
}

func (p fileStat) Read(ctx context.Context, a pageapi.FileTarget) (pageapi.FileInfo, error) {
	files := p.files(ctx)
	c, err := files.Stat(a.Path)
	if err != nil {
		return pageapi.FileInfo{}, fileError(err)
	}
	out := pageapi.FileInfo{Path: c.Path, OutsideHome: c.OutsideHome}
	real := c.RealPath
	if real == "" {
		real = fsx.RealPath(c.Path)
	}
	// Whether there is unsaved text, and nothing of what it is.
	out.Unsaved = p.Unsaved.Has(real)
	if c.NotFound {
		return out, nil
	}
	mode := int(c.Mode.Perm())
	out.Exists, out.RealPath, out.Dir, out.ModifiedAt, out.Etag, out.Mode = true, c.RealPath, c.IsDir, c.ModifiedAt, c.Revision, &mode
	if !c.IsDir {
		out.Size, out.MIME, out.Media = int(c.Size), c.MIMEType, mediaKind(c.MIMEType)
		out.Viewable, _ = files.Roots.Probe("", c.Path)
		// The page may read this file, so it may know as much. No watch reads it: it is asked
		// again only when its state on the disk is another one.
		_, err := p.CheckEdit(ctx, "", c.Path)
		out.Editable = err == nil
	}
	return out, nil
}

// FileLinks gives an open page addresses of files (preview.PageLinks).
type FileLinks interface {
	// URL is the address of the file at path until page ends.
	URL(page context.Context, path, revision string) (string, error)
}

// ForPage gives a page's read the address of the file for that page. Opened and not only
// looked at: an address of a file that cannot be read is of no use. One that the user showed to
// the page (fsx.GrantOf) is served under the same grant.
func (p fileStat) ForPage(page context.Context, _ pageapi.FileTarget, v pageapi.FileInfo) (pageapi.FileInfo, error) {
	if !v.Exists || v.Dir || p.Links == nil {
		return v, nil
	}
	f, c, err := p.openFile(page, v.Path)
	if err != nil {
		return v, nil
	}
	_ = f.Close()
	url, err := p.Links.URL(page, v.Path, c.Revision)
	if err != nil {
		return v, err
	}
	v.URL = url
	return v, nil
}

// statEvery is how often a watched path is asked for, which no page waits for in a checkout.
const statEvery = time.Second

func (p fileStat) Changes(a pageapi.FileTarget) []plugin.Change {
	return []plugin.Change{
		p.statChange(a.Path),
		plugin.On(p.Bus, func(e project.Event) bool {
			files, ok := e.(project.WorktreeFilesChanged)
			return ok && touches(files, a.Path)
		}),
		// Published only when a file gains or loses unsaved text, not as the user types.
		plugin.On(p.Bus, func(e unsaved.Changed) bool { return e.Path == fsx.RealPath(a.Path) }),
	}
}

// statChange is a change whenever the path leads to another file or folder, to another state
// of it, or to nothing. It costs one stat each statEvery and at each file the app writes,
// whichever that is, since the path may lead there by a symlink, and a read only when there
// is something to read.
func (d Deps) statChange(path string) plugin.Change {
	return plugin.Looked(func() string { return lookAt(path) },
		plugin.Every(statEvery), plugin.On[project.FileWritten](d.Bus, nil))
}

// lookAt is what one stat tells of path, to compare.
func lookAt(path string) string {
	fi, err := os.Stat(path)
	if err != nil {
		return err.Error()
	}
	return fi.Mode().String() + " " + fsx.RevisionOf(fi)
}

// touches reports whether e may be about path, itself or a folder it is in.
func touches(e project.WorktreeFilesChanged, path string) bool {
	if !fsx.Within(e.Path, path) {
		return false
	}
	if e.Truncated || len(path) == len(e.Path) {
		return true
	}
	rel := path[len(e.Path)+1:]
	for _, f := range e.Files {
		if fsx.Within(strings.TrimSuffix(f.Path, "/"), rel) {
			return true
		}
	}
	return false
}
