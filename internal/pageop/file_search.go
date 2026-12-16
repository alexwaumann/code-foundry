package pageop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"time"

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
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileSearch, fileSearch{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileSearchText, fileSearchText{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileInfer, fileInfer{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileDirectories, fileDirectories{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileIgnored, fileIgnored{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.CheckoutSkills, checkoutSkills{d}) })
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

// fileSearch finds files by name.
type fileSearch struct{ Deps }

func (fileSearch) Normalize(a *pageapi.FileSearchArgs) error {
	if n := len(fuzzy.Words(a.Query)); n > fuzzy.MaxWords {
		return fmt.Errorf("query has %d words, at most %d", n, fuzzy.MaxWords)
	}
	if err := checkLimit(&a.Limit, fsx.DefaultFileLimit, fsx.MaxFileLimit); err != nil {
		return err
	}
	return checkCheckouts(a.Checkouts, 1)
}

func (p fileSearch) Read(ctx context.Context, a pageapi.FileSearchArgs) (pageapi.FileMatches, error) {
	srcs, places, err := p.sources(a.Checkouts)
	if err != nil {
		return pageapi.FileMatches{}, err
	}
	matches, truncated, capped, err := p.Finder.Index().SearchSources(ctx, srcs, a.Query, a.Limit, a.FilesOnly)
	if err != nil {
		return pageapi.FileMatches{}, err
	}
	out := pageapi.FileMatches{Truncated: truncated, IncludedCapped: capped, Matches: make([]pageapi.FileMatch, len(matches))}
	for i, m := range matches {
		at := places[m.Source]
		out.Matches[i] = pageapi.FileMatch{ProjectID: at.project, Checkout: at.checkout, Path: m.Path, IsDir: m.IsDir, Ignored: m.Ignored,
			PathPositions: orEmpty(m.PathPositions), ProjectPositions: orEmpty(m.NamePositions)}
	}
	return out, nil
}

// fileSearchText finds files by what is in them.
type fileSearchText struct{ Deps }

const (
	defaultTextLines = 500
	// textSearchTime leaves a search time to answer with what it has found: a read that takes
	// much longer has failed.
	textSearchTime = 12 * time.Second
)

func (fileSearchText) Normalize(a *pageapi.TextSearchArgs) error {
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

func (p fileSearchText) Read(ctx context.Context, a pageapi.TextSearchArgs) (pageapi.TextMatches, error) {
	srcs, places, err := p.sources(a.Checkouts)
	if err != nil {
		return pageapi.TextMatches{}, err
	}
	out := pageapi.TextMatches{Files: []pageapi.TextFileMatch{}}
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
				LineCount: f.LineCount, LineCountCapped: f.LineCountCapped, Lines: make([]pageapi.TextLineMatch, min(len(f.Lines), room))}
			for i := range m.Lines {
				m.Lines[i] = textLine(f.Lines[i])
			}
			text, err := json.Marshal(m)
			if err != nil {
				return err
			}
			if size += len(text); size > listPageBytes && len(out.Files) > 0 {
				return errFull
			}
			out.Files = append(out.Files, m)
			if lines += len(m.Lines); len(m.Lines) < len(f.Lines) {
				return errFull
			}
		}
		return nil
	})
	out.IncludedCapped = sum.IncludeCapped
	out.TimedOut = sum.TimedOut || ctx.Err() == nil && errors.Is(err, context.DeadlineExceeded)
	out.Truncated = out.TimedOut || sum.TotalCapped || errors.Is(err, errFull)
	switch {
	case err == nil, out.Truncated:
		return out, nil
	case errors.Is(err, textsearch.ErrInvalidQuery):
		return out, &pageapi.Error{Code: pageapi.Invalid, Err: err}
	case errors.Is(err, ripgrep.ErrMissing), errors.Is(err, ripgrep.ErrBroken):
		return out, &pageapi.Error{Code: pageapi.Unavailable, Err: err}
	}
	return out, err
}

func textLine(l textsearch.Line) pageapi.TextLineMatch {
	out := pageapi.TextLineMatch{Line: l.Number, Text: l.Text, Ranges: make([]pageapi.TextRange, len(l.Ranges)), CutStart: l.CutStart, CutEnd: l.CutEnd}
	for i, r := range l.Ranges {
		out.Ranges[i] = pageapi.TextRange{Start: r.Start, End: r.End}
	}
	return out
}

// fileInfer is the files that a path in a text may mean.
type fileInfer struct{ Deps }

const inferredFiles = 50

func (fileInfer) Normalize(a *pageapi.FileInferArgs) error {
	if !filepath.IsLocal(a.Path) || filepath.Clean(a.Path) != a.Path || a.Path == "." || strings.HasPrefix(a.Path, "~/") {
		return errors.New("path is not the plain relative path of a file")
	}
	if a.Offset < 0 {
		return errors.New("offset is not negative")
	}
	return checkCheckouts(a.Checkouts, 1)
}

func (p fileInfer) Read(ctx context.Context, a pageapi.FileInferArgs) (pageapi.InferredFiles, error) {
	srcs, places, err := p.sources(a.Checkouts)
	if err != nil && len(a.Checkouts) > 1 {
		srcs, places, err = p.sources(a.Checkouts[:1])
	}
	if err != nil {
		return pageapi.InferredFiles{}, err
	}
	rows, err := p.Finder.Index().InferFiles(ctx, p.Files.Roots, srcs, []string{a.Path}, a.Offset, inferredFiles+1)
	if err != nil {
		return pageapi.InferredFiles{}, err
	}
	matches := rows[0]
	out := pageapi.InferredFiles{More: len(matches) > inferredFiles}
	matches = matches[:min(len(matches), inferredFiles)]
	out.Matches = make([]pageapi.InferredFile, len(matches))
	for i, m := range matches {
		at := places[m.Source]
		out.Matches[i] = pageapi.InferredFile{ProjectID: at.project, Checkout: at.checkout, Path: m.Path, Ignored: m.Ignored}
	}
	return out, nil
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
	out := pageapi.DirectoryMatches{Entries: make([]pageapi.DirectoryMatch, len(res.Entries)), Completion: res.Completion, Truncated: res.Truncated}
	for i, e := range res.Entries {
		out.Entries[i] = pageapi.DirectoryMatch{Path: e.Path, Name: e.Name, IsGit: e.IsGit, Registered: e.Registered}
	}
	return out, nil
}

// fileIgnored is what a project ignores.
type fileIgnored struct{ Deps }

func (fileIgnored) Normalize(a *pageapi.FileIgnoredArgs) error {
	if a.ProjectID == "" {
		return errors.New("expected a project's id")
	}
	if err := checkLimit(&a.Limit, fsx.DefaultSuggestLimit, fsx.MaxSuggestLimit); err != nil {
		return err
	}
	return nil
}

func (p fileIgnored) Read(ctx context.Context, a pageapi.FileIgnoredArgs) (pageapi.IgnoredFiles, error) {
	src, err := p.Finder.Source(a.ProjectID, "")
	if err != nil {
		return pageapi.IgnoredFiles{}, &pageapi.Error{Code: failure(err), Err: err}
	}
	if !src.Git {
		return pageapi.IgnoredFiles{}, errNotGit
	}
	src.Hidden = p.Files.Hidden
	got, err := fsx.SuggestIgnored(ctx, src, a.Text, a.Limit)
	if err != nil {
		return pageapi.IgnoredFiles{}, err
	}
	out := pageapi.IgnoredFiles{Entries: make([]pageapi.IgnoredFile, len(got.Entries)), Truncated: got.Truncated,
		TextFiles: got.TextFiles, TextFilesCapped: got.TextFilesCapped, TextError: got.TextError}
	for i, e := range got.Entries {
		out.Entries[i] = pageapi.IgnoredFile{Path: e.Path, IsDir: e.Dir, FileCount: e.Files, FileCountCapped: e.FilesCapped,
			Included: e.Included, MatchesText: e.MatchesText, PathPositions: orEmpty(e.Positions)}
	}
	return out, nil
}

// checkoutSkills is the skills and commands in checkouts and in the home folder.
type checkoutSkills struct{ Deps }

func (checkoutSkills) Normalize(a *pageapi.CheckoutSkillsArgs) error {
	if len(a.Checkouts) == 0 && !a.User {
		return errors.New("expected checkouts or user")
	}
	return checkCheckouts(a.Checkouts, 0)
}

func (p checkoutSkills) Read(ctx context.Context, a pageapi.CheckoutSkillsArgs) (pageapi.CheckoutSkillList, error) {
	out := pageapi.CheckoutSkillList{Skills: []pageapi.CheckoutSkill{}}
	hidden := p.Files.Hidden()
	add := func(folder string, nested bool, at place) {
		for _, s := range fsx.ReadSkills(filepath.Join(folder, ".claude"), nested, slog.Default()) {
			if !hidden(s.Path) {
				out.Skills = append(out.Skills, pageapi.CheckoutSkill{Name: s.Name, Description: s.Description, Path: s.Path, ProjectID: at.project, Checkout: at.checkout})
			}
		}
	}
	for _, path := range a.Checkouts {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		if src, at, err := p.sourceAt(path); err == nil {
			add(src.Dir, true, at)
		}
	}
	if a.User {
		add(p.Files.Roots.Home, false, place{})
	}
	return out, nil
}
