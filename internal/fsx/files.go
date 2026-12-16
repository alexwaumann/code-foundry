package fsx

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/fuzzy"
)

// File search for the composer's "@" completion and the file finder
// (FilesystemService.SearchFiles).

// Bounds and defaults of file search.
const (
	// MaxWalkEntries bounds the walk of a project without git.
	MaxWalkEntries = 50_000
	// MaxGitFiles bounds the files read from git ls-files.
	MaxGitFiles = 200_000
	// DefaultFileLimit and MaxFileLimit bound one search's matches.
	DefaultFileLimit = 50
	MaxFileLimit     = 200
	// MaxSearchSources bounds the checkouts of one search (below maxCachedCheckouts, so
	// one search never evicts its own lists).
	MaxSearchSources = 16
	// FileCacheTTL is how long an unwatched checkout's candidate list is reused.
	FileCacheTTL = 5 * time.Second
	// WatchedFileCacheTTL is how long a watched checkout's candidate list is reused
	// before a backstop refresh; FSEvents invalidations clear it immediately on
	// structural changes (create, remove, rename, .gitignore, HEAD/branch).
	WatchedFileCacheTTL = 5 * time.Minute
	// maxCachedCheckouts bounds the cache; the oldest entry goes first.
	maxCachedCheckouts = 32
)

// gitFilesTimeout bounds one git ls-files.
const gitFilesTimeout = 15 * time.Second

// GitEnv is gitEnv, for the stores that run git themselves.
func GitEnv(base []string) []string { return gitEnv(base) }

// gitEnv is base without the variables that would point git at another repository
// (a daemon started from a git hook inherits them), plus GIT_OPTIONAL_LOCKS=0 so
// listing never rewrites the index (which would fire the project store's watcher) and
// GIT_TERMINAL_PROMPT=0. The project store's runner builds its git environment on it.
func gitEnv(base []string) []string {
	out := make([]string, 0, len(base)+2)
	for _, kv := range base {
		name, _, _ := strings.Cut(kv, "=")
		switch name {
		case "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
			"GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_PREFIX",
			"GIT_OPTIONAL_LOCKS", "GIT_TERMINAL_PROMPT":
			continue
		}
		out = append(out, kv)
	}
	return append(out, "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0")
}

// FileEntry is a file or directory of a checkout.
type FileEntry struct {
	// Path is relative to the checkout, "/"-separated, without "./" or a trailing "/".
	Path  string
	IsDir bool
	// Ignored: git ignores it, and an include pattern brought it in (a directory: only
	// included files are under it).
	Ignored bool
}

// WithParentDirs returns files plus every directory they imply ("a/b/c.go" implies
// "a" and "a/b"), deduplicated, directories first in order of first appearance, then
// the files in their given order. Empty paths and leading "./" are dropped.
func WithParentDirs(files []string) []FileEntry {
	seen := make(map[string]bool, len(files)/4)
	var dirs []FileEntry
	out := make([]FileEntry, 0, len(files))
	for _, f := range files {
		f = strings.TrimPrefix(f, "./")
		f = strings.TrimSuffix(f, "/")
		if f == "" {
			continue
		}
		for i := 0; i < len(f); i++ {
			if f[i] != '/' {
				continue
			}
			d := f[:i]
			if !seen[d] {
				seen[d] = true
				dirs = append(dirs, FileEntry{Path: d, IsDir: true})
			}
		}
		out = append(out, FileEntry{Path: f})
	}
	return append(dirs, out...)
}

// GitFiles lists a git checkout's tracked files and its untracked files that are not
// ignored (git ls-files -co --exclude-standard), with their parent directories. At
// most MaxGitFiles files are read; truncated reports more.
func GitFiles(ctx context.Context, dir string) (entries []FileEntry, truncated bool, err error) {
	files, truncated, err := gitPaths(ctx, dir)
	if err != nil {
		return nil, false, err
	}
	return WithParentDirs(files), truncated, nil
}

// WithIncluded is WithParentDirs(files) followed by the included ignored files and the
// directories only they imply, all marked Ignored. A path already listed stays as it is.
func WithIncluded(files, ignored []string) []FileEntry {
	out := WithParentDirs(files)
	if len(ignored) == 0 {
		return out
	}
	have := make(map[string]bool, len(out))
	for _, e := range out {
		have[e.Path] = true
	}
	for _, e := range WithParentDirs(ignored) {
		if !have[e.Path] {
			e.Ignored = true
			out = append(out, e)
		}
	}
	return out
}

// gitPaths is GitFiles' file list, without the directories.
func gitPaths(ctx context.Context, dir string) (files []string, truncated bool, err error) {
	ctx, cancel := context.WithTimeout(ctx, gitFilesTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "-C", dir, "ls-files", "-co", "--exclude-standard", "-z")
	cmd.Env = gitEnv(os.Environ())
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	outb, err := cmd.Output()
	if err != nil {
		return nil, false, fmt.Errorf("fsx: git ls-files in %s: %w: %s", dir, err, strings.TrimSpace(stderr.String()))
	}
	seen := map[string]bool{} // -co can list a path twice (tracked and deleted-but-present)
	for _, p := range bytes.Split(outb, []byte{0}) {
		if len(p) == 0 {
			continue
		}
		s := string(p)
		if seen[s] {
			continue
		}
		if len(files) == MaxGitFiles {
			truncated = true
			break
		}
		seen[s] = true
		files = append(files, s)
	}
	return files, truncated, nil
}

// WalkFiles walks a checkout without git: files and directories, skipping .git,
// node_modules and every directory whose name starts with "." (dotfiles are kept),
// without following symlinks, at most max entries (zero: MaxWalkEntries). Unreadable
// directories are skipped.
func WalkFiles(ctx context.Context, dir string, max int) (entries []FileEntry, truncated bool, err error) {
	max = cmp.Or(max, MaxWalkEntries)
	errFull := errors.New("full")
	err = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if p == dir {
			return err // the root itself must be readable
		}
		if err != nil {
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		name := d.Name()
		if d.IsDir() && (name == "node_modules" || strings.HasPrefix(name, ".")) {
			return fs.SkipDir
		}
		if len(entries) == max {
			truncated = true
			return errFull
		}
		rel, err := filepath.Rel(dir, p)
		if err != nil {
			return nil
		}
		entries = append(entries, FileEntry{Path: filepath.ToSlash(rel), IsDir: d.IsDir()})
		return nil
	})
	if err != nil && !errors.Is(err, errFull) {
		return nil, false, fmt.Errorf("fsx: walk %s: %w", dir, err)
	}
	return entries, truncated, nil
}

// listTimeout bounds one listing (git ls-files, then the walk if git fails). A listing
// runs apart from the request that started it, so it finishes and fills the cache even
// when that request is cancelled (the composer cancels the previous search on each
// keystroke).
const listTimeout = 30 * time.Second

// FileIndex searches checkouts, caching each one's candidate list for TTL so typing
// does not re-run git on every keystroke. Concurrent misses for one checkout share a
// single listing. Safe for concurrent use. The zero value is not ready; use
// NewFileIndex.
type FileIndex struct {
	ttl        time.Duration
	watchedTTL time.Duration
	now        func() time.Time
	log        *slog.Logger
	// list produces a checkout's candidates and whether the included ignored files were
	// cut at MaxIncludedFiles (listFiles; tests replace it).
	list func(ctx context.Context, dir string, git bool, include []string) ([]FileEntry, bool, error)

	mu       sync.Mutex
	entries  map[string]cachedFiles
	inflight map[string]*listing
	watched  map[string]bool
	gen      map[string]uint64
}

type cachedFiles struct {
	key   string
	dir   string
	files []FileEntry
	paths []string // files[i].Path, for fuzzy.RankSources
	// filePaths are the paths of the files alone (no directories); fileIdx[i] is
	// filePaths[i]'s index in files.
	filePaths []string
	fileIdx   []int
	// includeCapped: the included ignored files were cut at MaxIncludedFiles.
	includeCapped bool
	// hasInclude: listed with non-empty Include patterns. WorktreeFilesChanged does not
	// emit git-ignored files, so entries with include patterns keep the short FileCacheTTL.
	hasInclude bool
	created    time.Time
	// sorted is the files alone, by path, made on the first text search of the entry
	// (Files). A pointer, so every copy of the entry shares one.
	sorted *sortedFiles
}

// sortedFiles is a cached list's files sorted by path, built once.
type sortedFiles struct {
	once  sync.Once
	files []FileEntry
}

// listing is one in-flight listing of a checkout; c and err are set before done closes.
type listing struct {
	dir  string
	done chan struct{}
	c    cachedFiles
	err  error
}

// NewFileIndex returns an index with FileCacheTTL for unwatched checkouts and
// WatchedFileCacheTTL for watched checkouts. A nil log discards.
func NewFileIndex(log *slog.Logger) *FileIndex {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	x := &FileIndex{
		ttl:        FileCacheTTL,
		watchedTTL: WatchedFileCacheTTL,
		now:        time.Now,
		log:        log,
		entries:    map[string]cachedFiles{},
		inflight:   map[string]*listing{},
		watched:    map[string]bool{},
		gen:        map[string]uint64{},
	}
	x.list = x.listFiles
	return x
}

// SetWatched marks root as watched (or unwatched) by an external file watcher. Watched
// roots use WatchedFileCacheTTL (for listings without IncludeIgnored patterns) instead
// of FileCacheTTL and rely on Invalidate when their file set changes. Transitioning a
// root to watched invalidates any pre-watch cached entry so it is not silently promoted
// to the longer TTL.
func (x *FileIndex) SetWatched(root string, watched bool) {
	if root == "" {
		return
	}
	root = filepath.Clean(root)
	x.mu.Lock()
	defer x.mu.Unlock()
	if watched {
		if !x.watched[root] {
			x.watched[root] = true
			x.invalidateLocked(root)
		}
		return
	}
	delete(x.watched, root)
}

// Invalidate drops every cached and in-flight listing for root so the next search
// re-lists it. Any in-flight listing started before Invalidate still completes for its
// existing waiters, without storing its stale result back into the cache.
func (x *FileIndex) Invalidate(root string) {
	if root == "" {
		return
	}
	root = filepath.Clean(root)
	x.mu.Lock()
	defer x.mu.Unlock()
	x.invalidateLocked(root)
}

func (x *FileIndex) invalidateLocked(root string) {
	x.gen[root]++
	for k, e := range x.entries {
		if e.dir == root {
			delete(x.entries, k)
		}
	}
	for k, l := range x.inflight {
		if l.dir == root {
			delete(x.inflight, k)
		}
	}
}

func (x *FileIndex) ttlForLocked(e cachedFiles) time.Duration {
	if x.watched[e.dir] && !e.hasInclude {
		return x.watchedTTL
	}
	return x.ttl
}

// Source is one checkout of a search.
type Source struct {
	// Dir is absolute, symlinks resolved.
	Dir string
	// Git: list git's view (falling back to the walk when git ls-files fails), else walk.
	Git bool
	// Name is the checkout's project name, which leading or trailing query words may
	// match instead of the path when a search has several sources (fuzzy.Splits).
	Name string
	// Include are the patterns of git-ignored files to list too (IncludedIgnored): the
	// files.include_ignored setting's plus the project's. Ignored without Git.
	Include []string
	// Hidden is Reader.Hidden for a caller who may not read every file: what it hides is
	// left out, as if it were not there. Nil for the app's own windows.
	Hidden func() func(path string) bool
}

// Hides returns Hidden for paths relative to Dir. It is used for one list, in one goroutine.
func (s Source) Hides() func(rel string) bool {
	if s.Hidden == nil {
		return func(string) bool { return false }
	}
	hidden := s.Hidden()
	return func(rel string) bool { return hidden(filepath.Join(s.Dir, filepath.FromSlash(rel))) }
}

// Match is one result of SearchSources.
type Match struct {
	FileEntry
	// Source indexes the sources passed to SearchSources.
	Source int
	// PathPositions and NamePositions are the rune indices of Path and of the source's
	// Name that the query matched (fuzzy.Hit).
	PathPositions, NamePositions []int
}

// SearchSources fuzzy-matches query against the files and directories (only the files
// when filesOnly) of every source checkout and ranks them in one list
// (fuzzy.RankSources: best first, ties to the earlier source). limit is clamped to
// [1, MaxFileLimit] with zero meaning DefaultFileLimit. The checkouts are listed
// concurrently. includeCapped: some source's included ignored files were cut at
// MaxIncludedFiles, so files past them were not searched. When ctx ends first,
// SearchSources returns its error at once; the listings go on (at most listTimeout) and
// fill the cache for the next search.
func (x *FileIndex) SearchSources(ctx context.Context, sources []Source, query string, limit int, filesOnly bool) (matches []Match, truncated, includeCapped bool, err error) {
	if limit <= 0 {
		limit = DefaultFileLimit
	}
	limit = min(limit, MaxFileLimit)
	pending := make([]*listing, len(sources))
	for i, src := range sources {
		pending[i] = x.start(ctx, src)
	}
	lists := make([]cachedFiles, len(sources))
	ranked := make([]fuzzy.Source, len(sources))
	for i, l := range pending {
		select {
		case <-l.done:
		case <-ctx.Done():
			return nil, false, false, ctx.Err()
		}
		if l.err != nil { // with several checkouts, say which one
			return nil, false, false, fmt.Errorf("list %s: %w", sources[i].Dir, l.err)
		}
		lists[i] = l.c
		includeCapped = includeCapped || l.c.includeCapped
		ranked[i] = fuzzy.Source{Name: sources[i].Name, Paths: l.c.paths}
		if filesOnly {
			ranked[i].Paths = l.c.filePaths
		}
	}
	hides := make([]func(string) bool, len(sources))
	for i, src := range sources {
		hides[i] = src.Hides()
	}
	index := func(h fuzzy.Hit) int { // into its list's files
		if filesOnly {
			return lists[h.Source].fileIdx[h.Index]
		}
		return h.Index
	}
	hits, truncated, err := rankShown(ctx, ranked, query, limit, func(h fuzzy.Hit) bool {
		return hides[h.Source](lists[h.Source].files[index(h)].Path)
	})
	if err != nil {
		return nil, false, false, err
	}
	matches = make([]Match, len(hits))
	for i, h := range hits {
		matches[i] = Match{FileEntry: lists[h.Source].files[index(h)], Source: h.Source, PathPositions: h.PathPositions, NamePositions: h.NamePositions}
	}
	return matches, truncated, includeCapped, nil
}

// rankShown is fuzzy.RankSources without the hits that are hidden, of which truncated tells
// nothing either. To look at each hit is far cheaper than at each file, so it ranks more of
// them when too many of the best are hidden.
func rankShown(ctx context.Context, sources []fuzzy.Source, query string, limit int, hidden func(fuzzy.Hit) bool) (hits []fuzzy.Hit, truncated bool, err error) {
	for ask := limit + 1; ; ask *= 4 {
		if err := ctx.Err(); err != nil {
			return nil, false, err
		}
		hits, more := fuzzy.RankSources(sources, query, ask)
		hits = slices.DeleteFunc(hits, hidden)
		if len(hits) > limit {
			return hits[:limit], true, nil
		}
		if !more {
			return hits, false, nil
		}
	}
}

// Files returns each source's files (no directories) from the same cached lists
// SearchSources ranks, listing a checkout as it does, so text search covers exactly the
// files file search finds. Each list is sorted by path (byte order), without the paths
// that are not valid UTF-8 (a protobuf string cannot carry them). The slices are shared
// with the cache: read only. includeCapped is SearchSources'. When ctx ends first, Files
// returns its error; the listings go on and fill the cache. What a source hides is in its list.
func (x *FileIndex) Files(ctx context.Context, sources []Source) (lists [][]FileEntry, includeCapped bool, err error) {
	pending := make([]*listing, len(sources))
	for i, src := range sources {
		pending[i] = x.start(ctx, src)
	}
	out := make([][]FileEntry, len(sources))
	for i, l := range pending {
		select {
		case <-l.done:
		case <-ctx.Done():
			return nil, false, ctx.Err()
		}
		if l.err != nil {
			return nil, false, fmt.Errorf("list %s: %w", sources[i].Dir, l.err)
		}
		out[i] = l.c.sortedFiles()
		includeCapped = includeCapped || l.c.includeCapped
	}
	return out, includeCapped, nil
}

// sortedFiles is the entry's files by path, built on first use.
func (c cachedFiles) sortedFiles() []FileEntry {
	c.sorted.once.Do(func() {
		files := make([]FileEntry, 0, len(c.fileIdx))
		for _, i := range c.fileIdx {
			if utf8.ValidString(c.files[i].Path) {
				files = append(files, c.files[i])
			}
		}
		slices.SortFunc(files, func(a, b FileEntry) int { return strings.Compare(a.Path, b.Path) })
		c.sorted.files = files
	})
	return c.sorted.files
}

// start returns the listing of src: a finished one holding the cached list when it is
// fresh, else the one in flight for it, starting one if there is none. The key holds
// the include patterns, so a list made with other patterns is never served.
func (x *FileIndex) start(ctx context.Context, src Source) *listing {
	dir, git, include := filepath.Clean(src.Dir), src.Git, src.Include
	if !git {
		include = nil // no ignore notion without git
	}
	key := fmt.Sprintf("%t:%s", git, dir)
	for _, p := range include {
		key += "\x00" + p
	}
	now := x.now()
	x.mu.Lock()
	defer x.mu.Unlock()
	x.dropExpired(now)
	if c, ok := x.entries[key]; ok {
		l := &listing{dir: dir, done: make(chan struct{}), c: c}
		close(l.done)
		return l
	}
	l, ok := x.inflight[key]
	if !ok {
		l = &listing{dir: dir, done: make(chan struct{})}
		x.inflight[key] = l
		startGen := x.gen[dir]
		go x.fill(context.WithoutCancel(ctx), key, dir, git, slices.Clone(include), startGen, l)
	}
	return l
}

// fill lists dir, caches the list under key on success (unless invalidated while in
// flight), and finishes l.
func (x *FileIndex) fill(ctx context.Context, key, dir string, git bool, include []string, startGen uint64, l *listing) {
	ctx, cancel := context.WithTimeout(ctx, listTimeout)
	defer cancel()
	files, includeCapped, err := x.list(ctx, dir, git, include)
	var c cachedFiles
	if err == nil {
		// Stamp the entry when the listing is done: one slower than the TTL (a huge
		// project) would otherwise be cached already expired and re-run on every keystroke.
		now := x.now()
		c = cachedFiles{key: key, dir: dir, files: files, paths: make([]string, len(files)), includeCapped: includeCapped, hasInclude: len(include) > 0, created: now, sorted: &sortedFiles{}}
		for i, f := range files {
			c.paths[i] = f.Path
			if !f.IsDir {
				c.filePaths = append(c.filePaths, f.Path)
				c.fileIdx = append(c.fileIdx, i)
			}
		}
	}

	x.mu.Lock()
	if x.inflight[key] == l {
		delete(x.inflight, key)
	}
	if err == nil && x.gen[dir] == startGen {
		x.dropExpired(c.created)
		if len(x.entries) >= maxCachedCheckouts {
			oldest := slices.MinFunc(slices.Collect(maps.Values(x.entries)), func(a, b cachedFiles) int {
				return a.created.Compare(b.created)
			})
			delete(x.entries, oldest.key)
		}
		x.entries[key] = c
	}
	x.mu.Unlock()
	l.c, l.err = c, err
	close(l.done)
}

// dropExpired deletes the cached lists that are past their TTL at now. x.mu is held.
func (x *FileIndex) dropExpired(now time.Time) {
	for k, e := range x.entries {
		if now.Sub(e.created) >= x.ttlForLocked(e) {
			delete(x.entries, k)
		}
	}
}

// listFiles lists a checkout's candidates: git's view plus the ignored files include
// brings in (listed at the same time; includeCapped when they were cut at
// MaxIncludedFiles), else (no git, or git failed) the walk.
func (x *FileIndex) listFiles(ctx context.Context, dir string, git bool, include []string) (files []FileEntry, includeCapped bool, err error) {
	var truncated bool
	if git {
		var (
			ignored     []string
			ignoredFull bool
			ignoredErr  error
			wg          sync.WaitGroup
		)
		if len(include) > 0 {
			wg.Go(func() { ignored, ignoredFull, ignoredErr = IncludedIgnored(ctx, dir, include) })
		}
		var paths []string
		paths, truncated, err = gitPaths(ctx, dir)
		wg.Wait()
		switch {
		case err != nil:
			x.log.Debug("git ls-files failed; walking instead", "dir", dir, "err", err)
		case ignoredErr != nil: // the ignored files are extra: list the rest
			x.log.Warn("listing included ignored files failed", "dir", dir, "err", ignoredErr)
		case ignoredFull:
			x.log.Info("included ignored files capped", "dir", dir, "files", len(ignored))
		}
		if err == nil {
			files = WithIncluded(paths, ignored)
			includeCapped = ignoredFull
		}
	}
	if !git || err != nil {
		files, truncated, err = WalkFiles(ctx, dir, MaxWalkEntries)
		if err != nil {
			return nil, false, err
		}
	}
	if truncated {
		x.log.Info("file search candidates capped", "dir", dir, "entries", len(files))
	}
	return files, includeCapped, nil
}
