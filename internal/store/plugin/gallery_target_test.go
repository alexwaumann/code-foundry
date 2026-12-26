package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// galleryTabs is the window's layout as TabOf reads it.
func galleryTabs(tabs ...*layout.Tab) func(string) *layout.Tab {
	return func(id string) *layout.Tab {
		for _, t := range tabs {
			if t.ID == id {
				return t
			}
		}
		return nil
	}
}

// galleryModel is what the page of a gallery is told.
type galleryModel struct {
	pluginsdk.UiContext
	Title  string `json:"title"`
	Images []struct {
		Path    string `json:"path"`
		Caption string `json:"caption"`
	} `json:"images"`
}

func (r *readerEnv) gallery(w *watcher) (*plugin.SurfaceView, galleryModel) {
	r.t.Helper()
	v, _ := r.next(w)
	var model galleryModel
	if err := json.Unmarshal(v.Frontend.Context, &model); err != nil {
		r.t.Fatal(err)
	}
	return v, model
}

func galleryRef(surface, target, tab string) plugin.SurfaceRef {
	return plugin.SurfaceRef{Plugin: "reader", Surface: surface, Target: target, Tab: tab, Context: command.Context{ActiveThreadID: "s-2"}}
}

// A file surface with gallery draws a Gallery tab of the window: the tab's images, its name, and
// the thread and checkout it was opened for, whatever thread is selected.
func TestGalleryTarget(t *testing.T) {
	shots := &layout.Tab{ID: "t-g", Kind: "gallery", Thread: "s-1", Params: map[string]string{
		"title": "Shots", "project": "p-1", "base": "/wt/one",
		"images": `[{"path":"/wt/one/a.png","caption":"Before","stamp":1},{"path":"shots/b.PNG","stamp":2},{"path":"gone.png"},{"path":"~/x.png"},{"path":"/wt/one/./a.png"}]`,
	}}
	jpeg := &layout.Tab{ID: "t-j", Kind: "gallery", Thread: "s-1", Params: map[string]string{"title": "Mixed", "base": "/wt/one", "images": `[{"path":"/wt/one/a.png"},{"path":"/wt/one/c.jpg"}]`}}
	file := &layout.Tab{ID: "t-f", Kind: "file", Params: map[string]string{"path": "/wt/one/a.png"}}
	e := newReaderEnvWith(t, func(o *plugin.Options) { o.TabOf = galleryTabs(shots, jpeg, file) })

	first, _ := e.gallery(e.watchRef(galleryRef("file", "gallery:t-g", "t-g")))
	// Every member is there, the caption "" for none, so that a page needs no check. A relative
	// path is read against the checkout, as the window reads it; one with ~ names no file that the
	// two agree on (galleryPaths). The same file twice is there twice, as the tab has it.
	var raw map[string]any
	if err := json.Unmarshal(first.Frontend.Context, &raw); err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(raw); got != "map[images:[map[caption:Before path:/wt/one/a.png] map[caption: path:/wt/one/shots/b.PNG] map[caption: path:/wt/one/gone.png] map[caption: path:/wt/one/a.png]] projectId:p-1 threadId:s-1 title:Shots worktreePath:/wt/one]" {
		t.Fatalf("model %s", got)
	}
	// A surface for some files draws a gallery with every image one of them, and no other.
	if _, model := e.gallery(e.watchRef(galleryRef("pics", "gallery:t-g", "t-g"))); len(model.Images) != 4 || model.Title != "Shots" {
		t.Fatalf("pictures: %+v", model)
	}

	// A re-open with other images is another instance: the page never shows the old ones under the new.
	shots.Params = map[string]string{"title": "Shots", "base": "/wt/one", "images": `[{"path":"/wt/one/a.png","stamp":3}]`}
	if again, model := e.gallery(e.watchRef(galleryRef("file", "gallery:t-g", "t-g"))); again.Instance == first.Instance || len(model.Images) != 1 {
		t.Fatalf("re-open: %s %+v", again.Instance, model)
	}

	for _, c := range []struct {
		name    string
		ref     plugin.SurfaceRef
		code    error
		message string
	}{
		// What only the window says: a page, a plugin or the CLI names no tab, and gets no images.
		{"no tab", galleryRef("file", "gallery:t-g", ""), plugin.ErrFailedPrecondition, "drawn only in its own tab"},
		{"another tab's id", galleryRef("file", "gallery:t-g", "t-j"), plugin.ErrFailedPrecondition, "drawn only in its own tab"},
		{"gone", galleryRef("file", "gallery:t-x", "t-x"), plugin.ErrNotFound, "no tab t-x: open the gallery again"},
		{"no gallery", galleryRef("file", "gallery:t-f", "t-f"), plugin.ErrInvalidArgument, "tab t-f is no Gallery tab"},
		{"surface without gallery", galleryRef("table", "gallery:t-g", "t-g"), plugin.ErrInvalidArgument, "table draws no Gallery tabs"},
		{"an image of other files", galleryRef("pics", "gallery:t-j", "t-j"), plugin.ErrInvalidArgument, "pics is for *.png: c.jpg is not one of them"},
		{"another view", galleryRef("diff", "gallery:t-g", "t-g"), plugin.ErrInvalidArgument, "target does not match"},
	} {
		_, _, err := e.m.WatchSurface(context.Background(), c.ref)
		if !errors.Is(err, c.code) || !strings.Contains(err.Error(), c.message) {
			t.Errorf("%s: %v", c.name, err)
		}
	}
}
