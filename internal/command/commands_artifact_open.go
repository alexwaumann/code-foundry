package command

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"unicode/utf8"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const artifactCategory = "Artifacts"

// artifactOpenCommand is artifact.open: the tab of an artifact by its id. It is one of the
// caller's thread, which links it, or of no thread without one (the library).
func (d ViewDeps) artifactOpenCommand() Command {
	return Command{
		Name:         "artifact.open",
		JSON:         reflect.TypeFor[pageapi.NavigationResult](),
		NoPalette:    true,
		Title:        "Open Artifact",
		Description:  "Open an artifact in a tab, or show the tab it has. The thread beside which it opens links it.",
		Category:     artifactCategory,
		NoKeybinding: true,
		Args: []ArgSpec{
			artifactArg,
			versionArg("An earlier version, by its number (artifact list --artifact): it opens as it was kept, to read, in a tab of its own"),
			notForPages(openFocusArg), notForPages(openPaneArg),
		},
		Run: d.runArtifactOpen,
	}
}

// artifactArg names the artifact a command is about.
var artifactArg = ArgSpec{Name: "artifact", Type: String, Required: true, Positional: true, ID: ArtifactID, Description: "The artifact's id (a-…)" + IDHelp}

func (d ViewDeps) runArtifactOpen(ctx context.Context, uctx Context, a Args) (Result, error) {
	rec, err := d.Artifacts.Get(a.String("artifact"))
	if err != nil {
		return Result{}, artifactErr(err)
	}
	var t *v1.Thread
	if id := uctx.ActiveThreadID; id != "" {
		if t, err = itemThread(ctx, d.Thread, id); err != nil {
			return Result{}, err
		}
	}
	shown := rec
	if a.Has("version") {
		if shown, err = d.keptVersion(rec, a.Int("version")); err != nil {
			return Result{}, artifactErr(err)
		}
	}
	kind, params, err := d.artifactTab(ctx, shown, t)
	if err != nil {
		return Result{}, err
	}
	if a.Has("version") {
		params[core.VersionParam] = strconv.Itoa(a.Int("version"))
	}
	out, err := openItem(ctx, tabs{d.Layout}, d.Emitter, uctx, a, t.GetId(), kind, params)
	if err != nil {
		return Result{}, err
	}
	if t != nil {
		if _, _, err := d.Artifacts.Link(ctx, rec.ID, t.GetId(), openedBy(uctx), true); err != nil {
			return Result{}, fmt.Errorf("opened, but not linked to the thread: %w", artifactErr(err))
		}
		// A kept version is no page that a thread shows: its page asks before it reads anything.
		if rec.Kind == artifact.Page && d.PageShown != nil && !a.Has("version") {
			d.PageShown(ctx, t.GetId(), rec.File())
		}
	}
	res := out.result(uctx)
	res.JSON = pageapi.NavigationResult{Existing: out.Existing, Focused: out.TabFocused}
	return res, nil
}

// keptVersion is rec as version n of it was kept: its files are the kept copies, which nothing
// writes, and its title says which version it is. A file that the version had not is left out.
func (d ViewDeps) keptVersion(rec *artifact.Artifact, n int) (*artifact.Artifact, error) {
	v := rec.Version(n)
	if v == nil {
		_, err := d.Artifacts.KeptFile(rec.ID, n, 0) // says which versions it has
		return nil, err
	}
	out := *rec
	out.Files = nil
	for i, f := range v.Files {
		if f.Missing() {
			continue
		}
		p, err := d.Artifacts.KeptFile(rec.ID, n, i)
		if err != nil {
			return nil, err
		}
		out.Files = append(out.Files, p)
	}
	out.GivenTitle = fmt.Sprintf("%s, version %d", rec.Title(), n)
	return &out, nil
}

// artifactTab is the kind and the params of the tab that shows a, for thread t or for none (nil).
func (d ViewDeps) artifactTab(ctx context.Context, a *artifact.Artifact, t *v1.Thread) (kind string, params map[string]string, err error) {
	base := t.GetWorktreePath()
	if base == "" {
		base = filepath.Dir(a.File())
	}
	params = map[string]string{"project": t.GetProjectId(), "base": base}
	if a.Kind == artifact.Images {
		images, err := d.artifactImages(ctx, a, base)
		if err != nil {
			return "", nil, err
		}
		params[core.ArtifactParam] = a.ID
		params["title"], params["images"] = cutTitle(plainNote(a.Title()), maxGalleryTitle), images
		return tabGallery, params, nil
	}
	res, err := d.Files.ReadFile(ctx, connect.NewRequest(&v1.ReadFileRequest{BaseDir: base, Path: a.File(), MaxBytes: 1}))
	if err != nil {
		return "", nil, err
	}
	if res.Msg.GetNotFound() {
		return "", nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("artifact %s has no file any more: %s is gone", a.ID, a.File()))
	}
	params["path"] = a.File()
	if a.Kind == artifact.Page {
		params["page"], params["title"] = "1", cutTitle(plainNote(a.Title()), maxDiffTitle)
	}
	return tabFile, params, nil
}

// artifactImages are the images as the Gallery tab takes them. One that cannot be shown has a
// tile that says why; without any that can, there is nothing to open.
func (d ViewDeps) artifactImages(ctx context.Context, a *artifact.Artifact, base string) (string, error) {
	images := make([]galleryImage, len(a.Files))
	var failed []string
	for i, f := range a.Files {
		img, why, err := d.galleryRead(ctx, base, galleryEntry{Path: f})
		if err != nil {
			return "", err
		}
		images[i] = img
		if why != "" {
			failed = append(failed, fmt.Sprintf("%s: %s", f, why))
		}
	}
	if len(failed) == len(images) {
		return "", connect.NewError(connect.CodeNotFound, errors.New("artifact "+a.ID+" has no image that can be shown: "+strings.Join(galleryWarnings(failed), "; ")))
	}
	list, err := json.Marshal(images)
	return string(list), err
}

// cutTitle is title at most most characters long.
func cutTitle(title string, most int) string {
	if utf8.RuneCountInString(title) <= most {
		return title
	}
	return string([]rune(title)[:most-1]) + "…"
}
