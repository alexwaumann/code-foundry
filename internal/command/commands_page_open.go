package command

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// page.open: an HTML page in a tab beside a thread, with no card in its conversation: the File tab
// (file.open's check and the same frame, reloaded on every edit), with params page=1 and the
// title, which tell the GUI that the tab is the thread's page. The page is an artifact from then on,
// which the thread links. The daemon also records the thread as the page's owner (PageShown), so
// that the page keeps its bridge without a card in the log (components/files/usePageThread.ts). So
// the file must be under home: file.open also shows the temp folders, as plain pages without
// the bridge.

// pageOpenCommand is page.open.
func (d ViewDeps) pageOpenCommand() Command {
	return Command{
		Name:      "page.open",
		Page:      &PageAction{Changes: []string{"artifact.list", "layout.get"}, Navigation: true},
		JSON:      reflect.TypeFor[pageapi.NavigationResult](),
		NoPalette: true,
		Title:     "Open Page",
		Description: "Open an HTML page in a tab " + openLead +
			"the page alone, no card in the conversation, with the thread's /cf/v1/bridge.js. " +
			"--browser opens it in the user's browser instead, through the daemon, so that it has its styles; there it has no bridge.",
		Category:     pageCategory,
		NoKeybinding: true,
		When:         hasThreadOrCLI,
		Args: append([]ArgSpec{
			{Name: "path", Type: Path, Required: true, Positional: true,
				Description: "The .html or .htm file: absolute, ~/…, or relative to the current directory; under the home directory"},
			{Name: "title", Type: String, Description: fmt.Sprintf("The tab's title (default: the file's name), at most %d characters", maxDiffTitle)},
			{Name: "browser", Type: Bool, Description: "Open it in the user's browser, not in a tab; it needs no thread"},
			openThreadArg,
		}, placeArgsFocusForPages()...),
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			res, err := d.runPageOpen(ctx, uctx, a)
			// What a page's page.open gives: the message says where the tab is.
			if r, ok := res.JSON.(PanelResult); ok {
				res.JSON, res.panel = pageapi.NavigationResult{Existing: r.Existing, Focused: r.TabFocused}, &r
			}
			return res, err
		},
	}
}

func (d ViewDeps) runPageOpen(ctx context.Context, uctx Context, a Args) (Result, error) {
	id := a.String("thread")
	if a.Bool("browser") {
		return d.pageInBrowser(ctx, uctx, a, id)
	}
	if id == "" {
		return Result{}, InvalidArg("thread", "needs a thread whose tab to open (--thread, or run it inside a thread)")
	}
	var base string
	res, err := d.showItem(ctx, uctx, a, id, tabFile, func(ctx context.Context, t *v1.Thread, a Args) (map[string]string, error) {
		base = t.GetWorktreePath()
		params, err := d.pageCheck(ctx, t, a)
		if err != nil {
			return nil, err
		}
		_, _, err = artifactsFor(ctx, d.Artifacts).Attach(ctx, id, openedBy(uctx), artifact.Attachment{Files: []string{a.Path("path")}})
		if err != nil {
			return nil, artifactErr(err)
		}
		return params, nil
	})
	if err != nil {
		return Result{}, err
	}
	if d.PageShown != nil {
		d.PageShown(ctx, id, a.Path("path"))
	}
	// The tab's frame fills it, so a page without the bridge is not cut short there.
	res.Warnings = slices.DeleteFunc(d.pageWarnings(ctx, base, a.Path("path")), func(w string) bool { return w == WarnNoResize })
	// For the model that showed it; the app's own call prints nothing.
	if res.Message != "" {
		res.Message += "\n" + NextCheckLine(a.Path("path"), len(res.Warnings))
	}
	return res, nil
}

// inPagesRoot reports whether the file at p (symlinks followed) is in the threads' pages
// directories' folder (PagesRoot), which may be outside home.
func (d ViewDeps) inPagesRoot(p string) bool {
	if d.PagesRoot == "" || p == "" {
		return false
	}
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return false
	}
	for _, root := range []string{d.PagesRoot, evalOr(d.PagesRoot)} {
		if fsx.Within(filepath.Clean(root), real) {
			return true
		}
	}
	return false
}

// evalOr is p with its symlinks resolved, or p when that fails.
func evalOr(p string) string {
	if real, err := filepath.EvalSymlinks(p); err == nil {
		return real
	}
	return p
}

// pageCheck is page.open's check: an .html or .htm file, then
// file.open's, plus home only (a temp folder is everyone's, and the bridge acts as the
// thread) and the params that make the tab the thread's page.
func (d ViewDeps) pageCheck(ctx context.Context, t *v1.Thread, a Args) (map[string]string, error) {
	switch strings.ToLower(filepath.Ext(a.Path("path"))) {
	case ".html", ".htm":
	default:
		return nil, InvalidArg("path", "%s is not an .html or .htm file (file.open shows any file)", a.Path("path"))
	}
	params, outsideHome, err := d.readCheck(ctx, t, a)
	if err != nil {
		return nil, err
	}
	if outsideHome && !d.inPagesRoot(params["path"]) {
		return nil, InvalidArg("path", "%s is outside your home directory, and a page with the thread's bridge must be under it: "+
			"move it to your artifacts folder ($%s) or elsewhere under home, or show it without the bridge with file.open",
			a.Path("path"), paths.EnvPages)
	}
	if err := d.refuseSelfContained(ctx, t.GetWorktreePath(), a.Path("path")); err != nil {
		return nil, err
	}
	params["page"] = "1"
	title, err := diffText(a, "title", maxDiffTitle)
	if err != nil {
		return nil, err
	}
	if title != "" {
		params["title"] = title
	}
	return params, nil
}

// pageInBrowser is page.open --browser: the page in the user's browser, on its own origin on the
// pages listener, where its styles and its own files load as in a tab. A thread that opens it
// links it, as it would a tab.
func (d ViewDeps) pageInBrowser(ctx context.Context, uctx Context, a Args, thread string) (Result, error) {
	path := a.Path("path")
	switch strings.ToLower(filepath.Ext(path)) {
	case ".html", ".htm":
	default:
		return Result{}, InvalidArg("path", "%s is not an .html or .htm file", path)
	}
	for _, other := range []string{"title", "focus", "pane"} {
		if a.Has(other) {
			return Result{}, InvalidArg(other, "--%s is for a tab: it does not go with --browser", other)
		}
	}
	if d.PageInBrowser == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("no browser here"))
	}
	if err := keptFiles(ctx, d.Artifacts, []string{path}); err != nil {
		return Result{}, artifactErr(err)
	}
	url, err := d.PageInBrowser(ctx, path)
	if err != nil {
		var ce *connect.Error
		if errors.As(err, &ce) && ce.Code() == connect.CodeInvalidArgument {
			return Result{}, InvalidArg("path", "%s", strings.TrimPrefix(ce.Message(), "invalid argument: "))
		}
		return Result{}, err
	}
	if thread != "" {
		if _, _, err := artifactsFor(ctx, d.Artifacts).Attach(ctx, thread, openedBy(uctx), artifact.Attachment{Files: []string{path}}); err != nil {
			return Result{}, fmt.Errorf("opened, but not linked to the thread: %w", artifactErr(err))
		}
	}
	return Result{Message: "opened " + path + " in the browser at " + url, JSON: PanelResult{Windows: windowsOf(d.Emitter), Thread: thread}}, nil
}
