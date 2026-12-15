package thread

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"image/png"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// KindHTML represents both Page links and immutable, fileless visual snapshots.
// Only a file-backed item participates in Page identity, ownership or reuse.
const KindHTML ItemKind = "html"

// HTMLPage is an html item's payload.
type HTMLPage struct {
	// Markup holds a fileless snapshot, exclusive with Path and BaseDir.
	Markup      string `json:"markup,omitempty"`
	Icon        string `json:"icon,omitempty"`
	Description string `json:"description,omitempty"`
	Thumbnail   string `json:"thumbnail,omitempty"`
	// Path is relative to BaseDir when the file is inside it, else absolute.
	Path  string `json:"path"`
	Title string `json:"title,omitempty"`
	// BaseDir is the thread's cwd when the item was made.
	BaseDir string `json:"base_dir,omitempty"`
}

// htmlPage checks path for ShowHTML and returns the item's payload: an absolute path to
// a regular .html or .htm file under home or the pages root (paths.Pages, where the
// threads' $CODE_FOUNDRY_PAGES are, outside home with a side-by-side CODE_FOUNDRY_HOME),
// symlinks followed, as the page store takes it (internal/store/page). It is stored
// relative to cwd when inside it, except when cwd is home itself (a thread of no
// project): there "~/…" says more than a bare relative path. Each refusal says what to do
// instead.
func htmlPage(home, pages, cwd, path, title string) (*HTMLPage, error) {
	if path == "" || !filepath.IsAbs(path) {
		return nil, fmt.Errorf("%w: path %q is not an absolute path", ErrInvalidArgument, path)
	}
	path = filepath.Clean(path)
	switch strings.ToLower(filepath.Ext(path)) {
	case ".html", ".htm":
	default:
		return nil, fmt.Errorf("%w: %s is not an .html or .htm file: view.inline shows pages; "+
			"view.open.file shows any other file in a tab", ErrInvalidArgument, path)
	}
	outside := func(how string) error {
		return fmt.Errorf("%w: %s %s your home directory, and a page shown inline must be under it: write it to your "+
			"pages directory ($%s) or elsewhere under home, or show it without the bridge in a tab with view.open.file",
			ErrInvalidArgument, path, how, paths.EnvPages)
	}
	roots := append(spellings(home), spellings(pages)...)
	if !withinAny(roots, path) {
		return nil, outside("is outside")
	}
	real, err := filepath.EvalSymlinks(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, pageNotFound("no file at " + path)
	}
	if err != nil {
		return nil, fmt.Errorf("%w: %s: %w", ErrInvalidArgument, path, err)
	}
	if !withinAny(roots, real) {
		return nil, outside("links outside")
	}
	fi, err := os.Stat(real)
	if err != nil {
		return nil, fmt.Errorf("%w: %s: %w", ErrInvalidArgument, path, err)
	}
	if !fi.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: %s is a directory, not a file: show a page in it by its own path", ErrInvalidArgument, path)
	}
	p := &HTMLPage{Path: path, Title: strings.TrimSpace(title), BaseDir: cwd}
	if cwd != "" && fsx.Within(cwd, path) && path != cwd && filepath.Clean(cwd) != filepath.Clean(home) {
		if rel, err := filepath.Rel(cwd, path); err == nil {
			p.Path = filepath.ToSlash(rel)
		}
	}
	return p, nil
}

// spellings are p cleaned and with its symlinks resolved, without repeats; none for "".
func spellings(p string) []string {
	if p == "" {
		return nil
	}
	p = filepath.Clean(p)
	out := []string{p}
	if real, err := filepath.EvalSymlinks(p); err == nil && real != p {
		out = append(out, real)
	}
	return out
}

// withinAny reports whether p is under one of roots (fsx.Within, which ignores case).
func withinAny(roots []string, p string) bool {
	for _, r := range roots {
		if fsx.Within(r, p) {
			return true
		}
	}
	return false
}

// pageNotFound is ErrNotFound with its own message: "thread not found: no file at …"
// would send the caller looking for the thread (inline-html-2-fixes.md).
type pageNotFound string

func (e pageNotFound) Error() string { return string(e) }

// Is makes errors.Is(err, ErrNotFound) hold.
func (e pageNotFound) Is(target error) bool { return target == ErrNotFound }

// ShowHTMLOptions selects a snapshot or controls Page link reuse.
type ShowHTMLOptions struct {
	// Markup appends a snapshot. All file options must be empty.
	Markup                       string
	Icon, Description, Thumbnail string
	// Again forces another link even if one was already shown this turn.
	Again bool
	// Panel opens a tab too, so a link anywhere in the thread can be reused.
	Panel bool
}

// ShowHTMLResult is what ShowHTML did.
type ShowHTMLResult struct {
	Item Item
	// Reused identifies an existing Page link, possibly retitled.
	Reused bool
	// Earlier is the ID of an older link to the same file, if any.
	Earlier string
}

// ShowHTML serializes the append with the running turn. Only a Page may reuse
// a previous item and update its title. Visuals always get a new item ID.
func (m *Manager) ShowHTML(ctx context.Context, id, path, title string, o ShowHTMLOptions) (ShowHTMLResult, error) {
	if o.Markup != "" {
		if o.Icon != "" || o.Thumbnail != "" || o.Description != "" || path != "" || o.Panel || o.Again || strings.TrimSpace(o.Markup) == "" || len(o.Markup) > 256<<10 {
			return ShowHTMLResult{}, fmt.Errorf("%w: supply 1–262144 bytes of nonblank visual HTML without path, panel or again", ErrInvalidArgument)
		}
		// Each call goes through the turn writer, bypassing file identity, ownership and reuse.
		it, err := m.verbItem(ctx, id, func(Thread) (Item, error) {
			return Item{Kind: KindHTML, HTML: &HTMLPage{Markup: o.Markup, Title: strings.TrimSpace(title)}}, nil
		}, nil)
		return ShowHTMLResult{Item: it}, err
	}
	o.Icon = strings.ToLower(strings.TrimSpace(o.Icon))
	o.Description = strings.TrimSpace(o.Description)
	o.Thumbnail = strings.TrimSpace(o.Thumbnail)
	if len(o.Icon) > 64 || len(o.Description) > 1024 {
		return ShowHTMLResult{}, fmt.Errorf("%w: Page icon or description too long", ErrInvalidArgument)
	}
	if o.Thumbnail != "" {
		if len(o.Thumbnail) > 136<<10 {
			return ShowHTMLResult{}, fmt.Errorf("%w: thumbnail too large", ErrInvalidArgument)
		}
		data, err := base64.StdEncoding.DecodeString(o.Thumbnail)
		cfg, configErr := png.DecodeConfig(bytes.NewReader(data))
		if err != nil || len(data) > 96<<10 || configErr != nil || cfg.Width > 1024 || cfg.Height > 1024 {
			return ShowHTMLResult{}, fmt.Errorf("%w: thumbnail must be a base64 PNG up to 96 KiB and 1024 px per side", ErrInvalidArgument)
		}
		if _, err := png.Decode(bytes.NewReader(data)); err != nil {
			return ShowHTMLResult{}, fmt.Errorf("%w: invalid thumbnail PNG", ErrInvalidArgument)
		}
		o.Thumbnail = base64.StdEncoding.EncodeToString(data)
	}
	// Partial updates preserve the other fields. An explicit icon replaces a stale preview.
	decorate := func(p *HTMLPage) {
		p.Title = cmp.Or(strings.TrimSpace(title), p.Title)
		p.Description = cmp.Or(o.Description, p.Description)
		p.Icon = cmp.Or(o.Icon, p.Icon)
		if o.Icon != "" || o.Thumbnail != "" {
			p.Thumbnail = o.Thumbnail
		}
	}
	// The page's path is kept relative to the thread's checkout, which a setup is still making.
	if err := m.waitSetup(ctx, id); err != nil {
		return ShowHTMLResult{}, err
	}
	var abs string
	var res ShowHTMLResult
	it, err := m.verbItem(ctx, id, func(s Thread) (Item, error) {
		cwd := s.WorktreePath
		if cwd == "" {
			cwd = m.opts.Home
		}
		page, err := htmlPage(m.opts.Home, m.opts.PagesRoot, cwd, path, title)
		if err != nil {
			return Item{}, err
		}
		decorate(page)
		abs = filepath.Clean(path)
		return Item{Kind: KindHTML, HTML: page}, nil
	}, func(w itemWriter) (Item, bool) {
		prev, ok := w.log.shownHTML(abs, o.Panel)
		if !ok || o.Again {
			if older, ok := w.log.shownHTML(abs, true); ok {
				res.Earlier = older.ID
			}
			return Item{}, false
		}
		res.Reused = true
		updated := *prev.HTML
		decorate(&updated)
		if updated != *prev.HTML {
			if got, ok := w.change(prev.ID, func(it *Item) { it.HTML = &updated }); ok {
				return got, true
			}
		}
		return prev, true
	})
	res.Item = it
	if err == nil {
		m.recordPage(id, abs, pageShown) // reused too: showing it again is the latest show
	}
	return res, err
}

// shownHTML is the newest html item showing the page at abs since the last message the
// user sent (a queued one, not read yet, does not count), or anywhere with anywhere: its
// card is still the one in view, so showing the page again would only stack a second
// copy under it. An item shows the page when its path is abs or the same file under
// another spelling (a symlink to it, a symlinked folder, another letter case): the page
// store keys them as one page too.
func (t *threadLog) shownHTML(abs string, anywhere bool) (Item, bool) {
	var page os.FileInfo
	for _, it := range t.htmlItems(anywhere) {
		p := htmlItemPath(it.HTML)
		if p == abs {
			return it, true
		}
		if page == nil {
			fi, err := os.Stat(abs)
			if err != nil {
				continue // no file to be the same as: only abs itself is
			}
			page = fi
		}
		if fi, err := os.Stat(p); err == nil && os.SameFile(fi, page) {
			return it, true
		}
	}
	return Item{}, false
}

// htmlItems are the html items since the last message the user sent (shownHTML), or all
// of them with anywhere, newest first: looked at outside the lock, since telling a file's
// other spellings stats it.
func (t *threadLog) htmlItems(anywhere bool) []Item {
	t.mu.Lock()
	defer t.mu.Unlock()
	var out []Item
	for i := len(t.items) - 1; i >= 0; i-- {
		it := t.items[i]
		switch {
		case it.Kind == KindUserMessage && !it.Queued && !it.Unsent && !anywhere:
			return out
		case it.Kind == KindHTML && it.HTML != nil && it.HTML.Path != "":
			out = append(out, cloneItem(it))
		}
	}
	return out
}

// htmlItemPath is the absolute path an html item shows.
func htmlItemPath(p *HTMLPage) string {
	if filepath.IsAbs(p.Path) || p.BaseDir == "" {
		return filepath.Clean(p.Path)
	}
	return filepath.Join(p.BaseDir, filepath.FromSlash(p.Path))
}

// verbItem appends the item a verb adds to a thread's conversation (an html page, a
// theme card: the daemon's, not Claude's), which build makes from the thread's record. On
// the runner's goroutine while it runs, so it lands inside the running turn after the
// tool call that made it; else straight onto the stopped thread's log. The item's id is
// "<kind>-…". A thread in its setup has no runner for as long as that takes, so the item
// goes onto its log too, as a message sent meanwhile does (sendToSetup). reuse, when not
// nil, may answer with an item already in the log instead (on the same goroutine as the
// append, so nothing lands between the look and the add).
func (m *Manager) verbItem(ctx context.Context, id string, build func(Thread) (Item, error), reuse func(itemWriter) (Item, bool)) (Item, error) {
	for {
		live, closing, reserved, s, err := m.lifecycle(id)
		if err != nil {
			return Item{}, err
		}
		it, err := build(s)
		if err != nil {
			return Item{}, err
		}
		switch {
		case live != nil:
			got, err := live.call(ctx, threadCmd{verb: &it, reuse: reuse})
			if errors.Is(err, errProcessGone) {
				continue
			}
			return got, err
		case closing != nil:
			if err := waitDone(ctx, closing); err != nil {
				return Item{}, err
			}
			continue
		case reserved != nil && !s.SettingUp():
			select {
			case <-reserved:
			case <-ctx.Done():
				return Item{}, ctx.Err()
			}
			continue
		}
		log, err := m.thread(ctx, id)
		if err != nil {
			return Item{}, err
		}
		w := itemWriter{log: log, save: func(it Item) { m.saveItem(id, it) }}
		if reuse != nil {
			if got, ok := reuse(w); ok {
				return got, nil
			}
		}
		it.ID = string(it.Kind) + "-" + itemSuffix()
		return w.add(it), nil
	}
}

// onVerbItem is verbItem on the runner's goroutine.
func (r *runner) onVerbItem(it Item, reuse func(itemWriter) (Item, bool)) Item {
	if reuse != nil {
		if got, ok := reuse(r.st.proj.w); ok {
			return got
		}
	}
	it.ID = r.st.proj.nextID(string(it.Kind))
	return r.st.proj.w.add(it)
}
