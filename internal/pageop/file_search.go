package pageop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/fuzzy"
	"github.com/alexwaumann/code-foundry/internal/ripgrep"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/textsearch"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Finder is what the app's own file searches work with (*api.Filesystem).
type Finder interface {
	// Source is a registered project's checkout, as they take it.
	Source(projectID, checkout string) (fsx.Source, error)
	Index() *fsx.FileIndex
	Text() *textsearch.Searcher
}

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.MatchFiles, matchFiles{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.MatchText, matchText{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileInfer, fileInfer{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileViewable, fileViewable{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileDirectories, fileDirectories{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileIgnored, fileIgnored{d}) })
}

// place is the checkout that a search's source is, for its matches.
type place struct{ project, checkout string }

// checkCheckouts checks a list of checkouts.
func checkCheckouts(paths []string, least int) error {
	if len(paths) < least || len(paths) > fsx.MaxSearchSources {
		return fmt.Errorf("expected the paths of %d to %d checkouts", least, fsx.MaxSearchSources)
	}
	for _, p := range paths {
		if !filepath.IsAbs(p) {
			return fmt.Errorf("the checkout %q is not an absolute path", p)
		}
	}
	return nil
}

// sourceAt is the registered checkout at path, for a search that tells a page nothing of what
// it may not read.
func (d Deps) sourceAt(path string) (fsx.Source, place, error) {
	project, checkout, file := d.Checkout(filepath.Clean(path))
	if project == "" || file != "" {
		return fsx.Source{}, place{}, pageapi.Errorf(pageapi.NotFound, "no project has a checkout at %s", path)
	}
	src, err := d.Finder.Source(project, checkout)
	if err != nil {
		return src, place{}, &pageapi.Error{Code: failure(err), Err: err}
	}
	if err := d.Files.Check(src.Dir); err != nil {
		return src, place{}, fileError(err)
	}
	src.Hidden = d.Files.Hidden
	return src, place{project, checkout}, nil
}

// sources are the checkouts at paths, each once.
func (d Deps) sources(paths []string) ([]fsx.Source, []place, error) {
	var srcs []fsx.Source
	var places []place
	seen := map[string]bool{}
	for _, path := range paths {
		src, at, err := d.sourceAt(path)
		if err != nil {
			return nil, nil, err
		}
		if !seen[src.Dir] {
			seen[src.Dir] = true
			srcs, places = append(srcs, src), append(places, at)
		}
	}
	return srcs, places, nil
}

// matchFiles finds files by name.
type matchFiles struct{ Deps }

func (matchFiles) Normalize(a *pageapi.FileMatchArgs) error {
	if n := len(fuzzy.Words(a.Query)); n > fuzzy.MaxWords {
		return fmt.Errorf("query has %d words, at most %d", n, fuzzy.MaxWords)
	}
	if err := checkLimit(&a.Limit, fsx.DefaultFileLimit, fsx.MaxFileLimit); err != nil {
		return err
	}
	return checkCheckouts(a.Checkouts, 1)
}

func (p matchFiles) Read(ctx context.Context, a pageapi.FileMatchArgs) (pageapi.FileMatches, error) {
	srcs, places, err := p.sources(a.Checkouts)
	if err != nil {
		return pageapi.FileMatches{}, err
	}
	matches, truncated, capped, err := p.Finder.Index().SearchSources(ctx, srcs, a.Query, a.Limit, a.FilesOnly)
	if err != nil {
		return pageapi.FileMatches{}, err
	}
	out := pageapi.FileMatches{More: truncated, IncludedCapped: capped, Items: make([]pageapi.FileMatch, len(matches))}
	for i, m := range matches {
		at := places[m.Source]
		out.Items[i] = pageapi.FileMatch{ProjectID: at.project, Checkout: at.checkout, Path: m.Path, Dir: m.IsDir, Ignored: m.Ignored,
			PathPositions: orEmpty(m.PathPositions), ProjectPositions: orEmpty(m.NamePositions)}
	}
	return out, nil
}

// matchText finds files by what is in them.
type matchText struct{ Deps }

const (
	defaultTextLines = 500
	// textSearchTime leaves a search time to answer with what it has found: a read that takes
	// much longer has failed.
	textSearchTime = 12 * time.Second
)

func (matchText) Normalize(a *pageapi.FileMatchTextArgs) error {
	if a.Query == "" {
		return errors.New("query is empty")
	}
	if err := checkLimit(&a.Limit, defaultTextLines, textsearch.DefaultLimits.TotalLines); err != nil {
		return err
	}
	return checkCheckouts(a.Checkouts, 1)
}

// errFull ends a search whose answer is full.
var errFull = errors.New("the answer is full")

func (p matchText) Read(ctx context.Context, a pageapi.FileMatchTextArgs) (pageapi.TextMatches, error) {
	srcs, places, err := p.sources(a.Checkouts)
	if err != nil {
		return pageapi.TextMatches{}, err
	}
	out := pageapi.TextMatches{Items: []pageapi.TextFileMatch{}}
	size, lines := 0, 0
	query := textsearch.Query{Text: a.Query, MatchCase: a.MatchCase, WholeWord: a.WholeWord, Regex: a.Regex}
	out.CaseSensitive = query.CaseSensitive()
	searching, stop := context.WithTimeout(ctx, textSearchTime)
	defer stop()
	sum, err := p.Finder.Text().Search(searching, srcs, query, func(files []textsearch.File) error {
		for _, f := range files {
			at, room := places[f.Source], a.Limit-lines
			if room == 0 {
				return errFull
			}
			m := pageapi.TextFileMatch{ProjectID: at.project, Checkout: at.checkout, Path: f.Path, Ignored: f.Ignored,
				Lines: pageapi.TextLineMatches{Items: make([]pageapi.TextLineMatch, min(len(f.Lines), room))}}
			shown := m.Lines.Items
			for i := range shown {
				shown[i] = textLine(f.Lines[i])
			}
			if m.Lines.More = f.LineCountCapped || len(shown) < f.LineCount; !f.LineCountCapped {
				m.Lines.Total = &f.LineCount
			}
			text, err := json.Marshal(m)
			if err != nil {
				return err
			}
			if size += len(text); size > listPageBytes && len(out.Items) > 0 {
				return errFull
			}
			out.Items = append(out.Items, m)
			if lines += len(shown); len(shown) < len(f.Lines) {
				return errFull
			}
		}
		return nil
	})
	out.IncludedCapped = sum.IncludeCapped
	out.TimedOut = sum.TimedOut || ctx.Err() == nil && errors.Is(err, context.DeadlineExceeded)
	out.More = out.TimedOut || sum.TotalCapped || errors.Is(err, errFull)
	switch {
	case err == nil, out.More:
		return out, nil
	case errors.Is(err, textsearch.ErrInvalidQuery):
		return out, &pageapi.Error{Code: pageapi.Invalid, Err: err}
	case errors.Is(err, ripgrep.ErrMissing), errors.Is(err, ripgrep.ErrBroken):
		return out, &pageapi.Error{Code: pageapi.Unavailable, Err: err}
	}
	return out, err
}

func textLine(l textsearch.Line) pageapi.TextLineMatch {
	out := pageapi.TextLineMatch{Line: l.Number, Text: l.Text, Ranges: make([]pageapi.TextRange, len(l.Ranges)), TruncatedStart: l.CutStart, TruncatedEnd: l.CutEnd}
	for i, r := range l.Ranges {
		out.Ranges[i] = pageapi.TextRange{Start: r.Start, End: r.End}
	}
	return out
}

// fileInfer is the files that a path in a text may mean.
type fileInfer struct{ Deps }

const inferredFiles = 50

// inferredRow is how many files a row of paths has: two tell one from several.
const (
	inferredRow   = 2
	maxInferPaths = 64
)

func (fileInfer) Normalize(a *pageapi.FileInferArgs) error {
	if err := checkCheckouts(a.Checkouts, 1); err != nil {
		return err
	}
	if len(a.Paths) > 0 {
		if a.Path != "" || a.After != "" {
			return errors.New("paths is in place of path and after")
		}
		if len(a.Paths) > maxInferPaths {
			return fmt.Errorf("%d paths, at most %d", len(a.Paths), maxInferPaths)
		}
		for _, path := range a.Paths {
			if !plainPath(path) {
				return fmt.Errorf("%q is not the plain relative path of a file", path)
			}
		}
		return nil
	}
	if !plainPath(a.Path) {
		return errors.New("path is not the plain relative path of a file")
	}
	return checkAfter(a.After)
}

// plainPath is a relative path with no ./, .. or ~ in it.
func plainPath(path string) bool {
	return filepath.IsLocal(path) && filepath.Clean(path) == path && path != "." && !strings.HasPrefix(path, "~/")
}

func (p fileInfer) Read(ctx context.Context, a pageapi.FileInferArgs) (pageapi.InferredFiles, error) {
	srcs, places, err := p.sources(a.Checkouts)
	if err != nil && len(a.Checkouts) > 1 {
		srcs, places, err = p.sources(a.Checkouts[:1])
	}
	if err != nil {
		return pageapi.InferredFiles{}, err
	}
	if len(a.Paths) > 0 {
		return p.rows(ctx, srcs, places, a.Paths)
	}
	// A later page begins with the last file of the one before, to see that it is still there.
	from, _, _ := cutCursor(a.After)
	before := min(from, 1)
	rows, err := p.Finder.Index().InferFiles(ctx, p.Files.Roots, srcs, []string{a.Path}, from-before, before+inferredFiles+1)
	if err != nil {
		return pageapi.InferredFiles{}, err
	}
	found := make([]pageapi.InferredFile, len(rows[0]))
	for i, m := range rows[0] {
		at := places[m.Source]
		found[i] = pageapi.InferredFile{ProjectID: at.project, Checkout: at.checkout, Path: m.Path, Ignored: m.Ignored}
	}
	if before > 0 && (len(found) == 0 || afterFile(from, found[0]) != a.After) {
		return pageapi.InferredFiles{}, errMoved
	}
	found = found[before:]
	out := pageapi.InferredFiles{Items: found, More: len(found) > inferredFiles, Rows: []pageapi.InferredRow{}}
	if out.More {
		out.Items = found[:inferredFiles:inferredFiles]
		out.Next = afterFile(from+inferredFiles, found[inferredFiles-1])
	}
	return out, nil
}

// rows are what each of paths may mean, for a text that names them all.
func (p fileInfer) rows(ctx context.Context, srcs []fsx.Source, places []place, paths []string) (pageapi.InferredFiles, error) {
	found, err := p.Finder.Index().InferFiles(ctx, p.Files.Roots, srcs, paths, 0, inferredRow)
	if err != nil {
		return pageapi.InferredFiles{}, err
	}
	out := pageapi.InferredFiles{Items: []pageapi.InferredFile{}, Rows: make([]pageapi.InferredRow, len(paths))}
	for i, path := range paths {
		row := pageapi.InferredRow{Path: path, Items: []pageapi.InferredFile{}}
		if i < len(found) {
			for _, m := range found[i] {
				at := places[m.Source]
				row.Items = append(row.Items, pageapi.InferredFile{ProjectID: at.project, Checkout: at.checkout, Path: m.Path, Ignored: m.Ignored})
			}
		}
		out.Rows[i] = row
	}
	return out, nil
}

func afterFile(from int, f pageapi.InferredFile) string { return afterItem(from, f.Checkout, f.Path) }

// fileViewable is whether the viewer shows what is at some paths.
type fileViewable struct{ Deps }

func (fileViewable) Normalize(a *pageapi.FileViewableArgs) error {
	if len(a.Paths) == 0 || len(a.Paths) > maxInferPaths {
		return fmt.Errorf("expected 1 to %d paths", maxInferPaths)
	}
	return nil
}

// Read looks as the app's viewer does, which shows the user what no page may read: Keep takes
// that out for everybody else.
func (p fileViewable) Read(ctx context.Context, a pageapi.FileViewableArgs) (pageapi.ViewableFiles, error) {
	out := pageapi.ViewableFiles{Items: make([]pageapi.ViewableFile, len(a.Paths))}
	for i, path := range a.Paths {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		viewable, missing := p.Files.Roots.Probe("", path)
		out.Items[i] = pageapi.ViewableFile{Path: path, Viewable: viewable, Missing: missing}
	}
	return out, nil
}

// Keep gives a page, a plugin and an agent nothing of a path that file.stat refuses them.
func (p fileViewable) Keep(by command.Asker, _ pageapi.FileViewableArgs) (func(pageapi.ViewableFiles) pageapi.ViewableFiles, error) {
	if !by.Agent && !by.Outside {
		return nil, nil
	}
	return func(v pageapi.ViewableFiles) pageapi.ViewableFiles {
		items := slices.Clone(v.Items)
		for i, it := range items {
			if p.refused(it.Path) {
				items[i] = pageapi.ViewableFile{Path: it.Path}
			}
		}
		return pageapi.ViewableFiles{Items: items}
	}, nil
}

// refused is a path that file.stat does not answer for a page.
func (p fileViewable) refused(path string) bool {
	abs, err := p.Files.Resolve("", path)
	if err == nil {
		_, err = p.Files.Stat(abs)
	}
	return err != nil
}

// fileDirectories completes a path to folders.
type fileDirectories struct{ Deps }

func (fileDirectories) Normalize(*pageapi.DirectoriesArgs) error { return nil }

func (p fileDirectories) Read(_ context.Context, a pageapi.DirectoriesArgs) (pageapi.DirectoryMatches, error) {
	l := fsx.Lister{Root: p.Files.Roots.Home, Reader: p.Files, Registered: func(path string) bool {
		project, _, file := p.Checkout(path)
		return project != "" && file == ""
	}}
	res, err := l.List(a.Prefix)
	if err != nil {
		return pageapi.DirectoryMatches{}, fileError(err)
	}
	out := pageapi.DirectoryMatches{Items: make([]pageapi.DirectoryMatch, len(res.Entries)), More: res.Truncated, Completion: res.Completion}
	for i, e := range res.Entries {
		out.Items[i] = pageapi.DirectoryMatch{Path: e.Path, Name: e.Name, Git: e.IsGit, Registered: e.Registered}
	}
	return out, nil
}

// fileIgnored is what a project ignores.
type fileIgnored struct{ Deps }

func (fileIgnored) Normalize(a *pageapi.FileIgnoredArgs) error {
	if a.Project == "" {
		return errors.New("expected a project's id")
	}
	if err := checkLimit(&a.Limit, fsx.DefaultSuggestLimit, fsx.MaxSuggestLimit); err != nil {
		return err
	}
	return nil
}

func (p fileIgnored) Read(ctx context.Context, a pageapi.FileIgnoredArgs) (pageapi.IgnoredFiles, error) {
	src, err := p.Finder.Source(a.Project, "")
	if err != nil {
		return pageapi.IgnoredFiles{}, &pageapi.Error{Code: failure(err), Err: err}
	}
	if !src.Git {
		return pageapi.IgnoredFiles{}, errNotGit
	}
	// Names only, and where file.match looks: a checkout that file.read refuses has none.
	if err := p.Files.Check(src.Dir); err != nil {
		return pageapi.IgnoredFiles{}, fileError(err)
	}
	src.Hidden = p.Files.Hidden
	got, err := fsx.SuggestIgnored(ctx, src, a.Text, a.Limit)
	if err != nil {
		return pageapi.IgnoredFiles{}, err
	}
	out := pageapi.IgnoredFiles{Items: make([]pageapi.IgnoredFile, len(got.Entries)), More: got.Truncated,
		TextFiles: got.TextFiles, TextFilesCapped: got.TextFilesCapped, TextError: got.TextError}
	for i, e := range got.Entries {
		out.Items[i] = pageapi.IgnoredFile{Path: e.Path, Dir: e.Dir, FileCount: e.Files, FileCountCapped: e.FilesCapped,
			Included: e.Included, MatchesText: e.MatchesText, PathPositions: orEmpty(e.Positions)}
	}
	return out, nil
}

// checkoutSkills is the skills and commands in checkouts and in the home folder, for skill.list.
type checkoutSkills struct{ Deps }

func (p checkoutSkills) Read(ctx context.Context, checkouts []string, user bool) ([]pageapi.CheckoutSkill, error) {
	out := struct{ Items []pageapi.CheckoutSkill }{Items: []pageapi.CheckoutSkill{}}
	hidden := p.Files.Hidden()
	add := func(folder string, nested bool, at place) {
		for _, s := range fsx.ReadSkills(filepath.Join(folder, ".claude"), nested, slog.Default()) {
			if !hidden(s.Path) {
				out.Items = append(out.Items, pageapi.CheckoutSkill{Name: s.Name, Description: s.Description, Path: s.Path, ProjectID: at.project, Checkout: at.checkout})
			}
		}
	}
	for _, path := range checkouts {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if src, at, err := p.sourceAt(path); err == nil {
			add(src.Dir, true, at)
		}
	}
	if user {
		add(p.Files.Roots.Home, false, place{})
	}
	return out.Items, nil
}
