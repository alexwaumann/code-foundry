package plugin

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// scopeGallery is the target of a Gallery tab that a file surface with gallery draws:
// gallery:<tab id>. What the tab shows is in its params, which file.open --images and
// artifact.open write, so the target names the tab and the daemon reads the rest from the layout.
const scopeGallery pageapi.PluginScope = "gallery"

// galleryTabKind is the layout kind of a Gallery tab (internal/command tabGallery).
const galleryTabKind = "gallery"

// pageGallery is what the page of a gallery target is told beside its context: the tab's name
// and images (pagelib ViewContext title and images). It is not in pluginsdk.UiContext, which
// plugins compare with ==, and no plugin's backend hears of it.
type pageGallery struct {
	Title  string         `json:"title"`
	Images []galleryImage `json:"images"`
}

// galleryImage is one image of a gallery, as a page is told of it (pagelib GalleryImage).
type galleryImage struct {
	// Path is the file, an absolute path. A page reads it as it reads any file, and is refused one
	// that pages may not read: the model has its path, and nothing else of it.
	Path string `json:"path"`
	// Caption is "" for none, so that a page needs no check.
	Caption string `json:"caption"`
}

// pageModel is a page's context as it is told of it: a gallery's beside the rest.
func pageModel(pctx pluginsdk.UiContext, gallery *pageGallery) []byte {
	var b []byte
	if gallery == nil {
		b, _ = json.Marshal(pctx)
	} else {
		b, _ = json.Marshal(struct {
			pluginsdk.UiContext
			*pageGallery
		}{pctx, gallery})
	}
	return b
}

// galleryPath is where an image of a Gallery tab is: what the window makes of it too
// (surfaces/galleryTarget.ts galleryPaths), so that the image a page has open is one that the
// window finds in the tab. An image the tab could read has its absolute path in the params
// (file.open --images); one it could not keeps the path as the thread gave it. A relative one
// is read against the checkout; one with ~ or with no checkout to read it against names no
// file that both sides agree on, and the tab has it only to say it cannot be shown.
func galleryPath(base, path string) (string, bool) {
	switch {
	case filepath.IsAbs(path):
		return filepath.Clean(path), true
	case base == "" || path == "" || path == "~" || strings.HasPrefix(path, "~/"):
		return "", false
	}
	return filepath.Join(base, path), true
}

// galleryParamImage is one image in a Gallery tab's params, as file.open --images writes it
// (internal/command galleryImage).
type galleryParamImage struct {
	Path    string `json:"path"`
	Caption string `json:"caption"`
}

// gallery is a gallery target: the tab's images, for the tab that the window opens the surface in
// and for no other. A page that names another tab's id gets nothing of it.
func (m *Manager) gallery(spec pluginsdk.SurfaceSpec, tab string, at tabView) (string, pluginsdk.UiContext, *pageGallery, error) {
	var model pluginsdk.UiContext
	if !spec.Gallery {
		return "", model, nil, fmt.Errorf("%w: %s draws no Gallery tabs: its manifest says gallery: true for that", ErrInvalidArgument, spec.ID)
	}
	if at.tab == "" || at.tab != tab {
		return "", model, nil, fmt.Errorf("%w: a gallery target is drawn only in its own tab, which the window opens it in: open the Gallery tab and the view draws it there", ErrFailedPrecondition)
	}
	var tb *layout.Tab
	if m.opts.TabOf != nil {
		tb = m.opts.TabOf(tab)
	}
	if tb == nil {
		return "", model, nil, fmt.Errorf("%w: no tab %s: open the gallery again with file.open --images", ErrNotFound, tab)
	}
	if tb.Kind != galleryTabKind {
		return "", model, nil, fmt.Errorf("%w: tab %s is no Gallery tab: a file surface draws a File tab with file:<path>", ErrInvalidArgument, tab)
	}
	var list []galleryParamImage
	if err := json.Unmarshal([]byte(tb.Params["images"]), &list); err != nil {
		return "", model, nil, fmt.Errorf("%w: tab %s has no images that the daemon can read: open the gallery again with file.open --images", ErrFailedPrecondition, tab)
	}
	base := tb.Params["base"]
	if !filepath.IsAbs(base) {
		base = ""
	}
	model = pluginsdk.UiContext{ThreadID: tb.Thread, ProjectID: tb.Params["project"], WorktreePath: base}
	gallery := &pageGallery{Title: tb.Params["title"], Images: make([]galleryImage, 0, len(list))}
	for _, img := range list {
		path, ok := galleryPath(base, img.Path)
		if !ok {
			continue
		}
		// All images or none: a surface for some files draws a gallery only with every image one
		// of them, as the window chooses it.
		if !hostkit.MatchFileGlobs(spec.Files, path) {
			return "", model, nil, fmt.Errorf("%w: %s is for %s: %s is not one of them", ErrInvalidArgument, spec.ID, strings.Join(spec.Files, ", "), filepath.Base(path))
		}
		gallery.Images = append(gallery.Images, galleryImage{Path: path, Caption: img.Caption})
	}
	// The id changes with what the tab shows, so that a re-open with other images is another
	// instance, and a page never shows the old ones under the new. So an instance's gallery never
	// changes either.
	return scopeID(scopeGallery, tab, tb.Thread, tb.Params["title"], tb.Params["images"], tb.Params["project"], base), model, gallery, nil
}
