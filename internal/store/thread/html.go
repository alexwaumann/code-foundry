package thread

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
)

// KindHTML is the card of an artifact (attach.go), or a visual: a drawing in the reply, which is
// a part of the message and has no file.
const KindHTML ItemKind = "html"

// HTMLPage is an html item's payload.
type HTMLPage struct {
	// Markup is a visual's HTML. A card has none.
	Markup string `json:"markup,omitempty"`
	Title  string `json:"title,omitempty"`

	// The rest is a card's. Artifact is the id of the artifact it shows and ArtifactKind what kind
	// that is, both "" for the card of a page from before artifacts had records.
	Artifact     string        `json:"artifact,omitempty"`
	ArtifactKind artifact.Kind `json:"artifact_kind,omitempty"`
	Icon         string        `json:"icon,omitempty"`
	Description  string        `json:"description,omitempty"`
	// Thumbnail is a small base64 PNG that a card from before v1.0.0 can have.
	Thumbnail string `json:"thumbnail,omitempty"`
	// Path is the file, the first of images: relative to BaseDir when it is inside it, else
	// absolute.
	Path string `json:"path"`
	// Files are the absolute paths of all images; none for any other kind.
	Files []string `json:"files,omitempty"`
	// BaseDir is the thread's cwd when the item was made.
	BaseDir string `json:"base_dir,omitempty"`
}

// checkPage is what a page's path has to be to be attached: absolute, to a regular .html or .htm
// file under home or the artifacts folder (pages: paths.Artifacts and the link with its old name,
// outside home with a side-by-side CODE_FOUNDRY_HOME), symlinks followed, as the page store takes
// it (internal/store/page). Each refusal says what to do instead.
func checkPage(home string, pages []string, path string) error {
	if path == "" || !filepath.IsAbs(path) {
		return fmt.Errorf("%w: path %q is not an absolute path", ErrInvalidArgument, path)
	}
	path = filepath.Clean(path)
	outside := func(how string) error {
		return fmt.Errorf("%w: %s %s your home directory, and a page must be under it: write it to your "+
			"folder of artifacts ($%s) or elsewhere under home, or show it without the bridge in a tab with view.open.file",
			ErrInvalidArgument, path, how, paths.EnvPages)
	}
	roots := spellings(home)
	for _, p := range pages {
		if p != "" {
			roots = append(roots, spellings(p)...)
		}
	}
	if !withinAny(roots, path) {
		return outside("is outside")
	}
	real, err := filepath.EvalSymlinks(path)
	if errors.Is(err, fs.ErrNotExist) {
		return fileNotFound("no file at " + path)
	}
	if err != nil {
		return fmt.Errorf("%w: %s: %w", ErrInvalidArgument, path, err)
	}
	if !withinAny(roots, real) {
		return outside("links outside")
	}
	fi, err := os.Stat(real)
	if err != nil {
		return fmt.Errorf("%w: %s: %w", ErrInvalidArgument, path, err)
	}
	if !fi.Mode().IsRegular() {
		return fmt.Errorf("%w: %s is a directory, not a file: attach a page in it by its own path", ErrInvalidArgument, path)
	}
	return nil
}

// cardPath is an absolute path as an item keeps it: relative to cwd when inside it, except when
// cwd is home itself (a thread of no project), where "~/…" says more than a bare relative path.
func cardPath(home, cwd, path string) string {
	path = filepath.Clean(path)
	if cwd != "" && fsx.Within(cwd, path) && path != cwd && filepath.Clean(cwd) != filepath.Clean(home) {
		if rel, err := filepath.Rel(cwd, path); err == nil {
			return filepath.ToSlash(rel)
		}
	}
	return path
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

// fileNotFound is ErrNotFound with its own message: "thread not found: no file at …"
// would send the caller looking for the thread.
type fileNotFound string

func (e fileNotFound) Error() string { return string(e) }

// Is makes errors.Is(err, ErrNotFound) hold.
func (e fileNotFound) Is(target error) bool { return target == ErrNotFound }

// maxVisual is the longest HTML of a visual, in bytes.
const maxVisual = 256 << 10

// ShowVisual appends a visual to the thread's conversation, inside the running turn if there is
// one. Each is a new item.
func (m *Manager) ShowVisual(ctx context.Context, id, markup, title string) (Item, error) {
	if strings.TrimSpace(markup) == "" || len(markup) > maxVisual {
		return Item{}, fmt.Errorf("%w: a visual is 1 to %d bytes of nonblank HTML", ErrInvalidArgument, maxVisual)
	}
	return m.verbItem(ctx, id, func(Thread) (Item, error) {
		return Item{Kind: KindHTML, HTML: &HTMLPage{Markup: markup, Title: strings.TrimSpace(title)}}, nil
	}, nil)
}

// shownCard is the newest card of the artifact with this id and these files since the last
// message the user sent (a queued one, not read yet, does not count), or anywhere with anywhere:
// it is still the one in view, so another would only stack a second copy under it. A card from
// before artifacts had records is told by its file, also under another spelling of it (a symlink
// to it, a symlinked folder, another letter case).
func (t *threadLog) shownCard(id string, files []string, anywhere bool) (Item, bool) {
	var infos []os.FileInfo
	for _, it := range t.cards(anywhere) {
		if it.HTML.Artifact != "" {
			if it.HTML.Artifact == id {
				return it, true
			}
			continue
		}
		p := cardFile(it.HTML)
		if slices.Contains(files, p) {
			return it, true
		}
		if infos == nil {
			infos = []os.FileInfo{}
			for _, f := range files {
				if fi, err := os.Stat(f); err == nil {
					infos = append(infos, fi)
				}
			}
		}
		if fi, err := os.Stat(p); err == nil && slices.ContainsFunc(infos, func(x os.FileInfo) bool { return os.SameFile(fi, x) }) {
			return it, true
		}
	}
	return Item{}, false
}

// cards are the artifacts' cards since the last message the user sent (shownCard), or all
// of them with anywhere, newest first: looked at outside the lock, since telling a file's
// other spellings stats it.
func (t *threadLog) cards(anywhere bool) []Item {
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

// cardFile is the absolute path a card shows.
func cardFile(p *HTMLPage) string {
	if filepath.IsAbs(p.Path) || p.BaseDir == "" {
		return filepath.Clean(p.Path)
	}
	return filepath.Join(p.BaseDir, filepath.FromSlash(p.Path))
}

// verbItem appends the item a verb adds to a thread's conversation (an artifact's card, a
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
