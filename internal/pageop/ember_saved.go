package pageop

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"unicode/utf8"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What Ember keeps on disk: its memory, the saved results of its tasks, and the chats from before
// a reset.

func init() {
	provide(func(d Deps) plugin.Provider {
		return plugin.Watched(pageapi.EmberMemoryList, emberMemoryList{emberPrivate{d}})
	})
	provide(func(d Deps) plugin.Provider {
		return plugin.Watched(pageapi.EmberTaskVersions, emberVersions{emberPrivate{d}})
	})
	provide(func(d Deps) plugin.Provider {
		return plugin.OneShot(pageapi.EmberTaskVersion, emberVersion{emberPrivate{d}})
	})
	provide(func(d Deps) plugin.Provider {
		return plugin.OneShot(pageapi.EmberTaskVersionFile, emberVersionFile{emberPrivate{d}})
	})
	provide(func(d Deps) plugin.Provider {
		return plugin.Watched(pageapi.EmberArchiveList, emberArchiveList{emberForUser{d}})
	})
	provide(func(d Deps) plugin.Provider {
		return plugin.OneShot(pageapi.EmberArchiveRead, emberArchiveRead{emberForUser{d}})
	})
	provide(func(d Deps) plugin.Provider {
		return plugin.OneShot(pageapi.EmberResetReview, emberResetReview{emberForUser{d}})
	})
}

// emberMemoryList is what Ember remembers.
type emberMemoryList struct{ emberPrivate }

func (emberMemoryList) Normalize(*pageapi.None) error { return nil }

func (p emberMemoryList) Read(context.Context, pageapi.None) (pageapi.EmberMemoryListResult, error) {
	list, err := p.Ember.MemoryEntries()
	if err != nil {
		return pageapi.EmberMemoryListResult{}, emberError(err)
	}
	out := pageapi.EmberMemoryListResult{Entries: make([]pageapi.EmberMemory, len(list))}
	for i, e := range list {
		out.Entries[i] = pageapi.EmberMemory{ID: e.ID, Kind: pageapi.EmberMemoryKind(e.Kind), Text: e.Text, Project: e.Project, Source: e.Source, Date: e.Date}
	}
	return out, nil
}

// Changes are the store's writes, and those of the user, who may edit the file: a look at it
// each second finds them.
func (p emberMemoryList) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{plugin.On[ember.MemoryChanged](p.Bus, nil), p.statChange(p.Ember.MemoryPath())}
}

// emberVersions is the saved results of a task.
type emberVersions struct{ emberPrivate }

func (emberVersions) Normalize(a *pageapi.EmberTaskArgs) error { return checkTask(a.ID) }

func (p emberVersions) Read(ctx context.Context, a pageapi.EmberTaskArgs) (pageapi.EmberVersionListResult, error) {
	list, err := p.Ember.ListVersions(ctx, a.ID)
	if err != nil {
		return pageapi.EmberVersionListResult{}, emberError(err)
	}
	out := pageapi.EmberVersionListResult{Versions: make([]pageapi.EmberVersion, len(list))}
	for i, v := range list {
		out.Versions[i] = pageapi.EmberVersion{
			TaskID: v.TaskID, Version: int(v.Version), UpdatedAt: fromMillis(v.UpdatedAtMs), Title: v.Title, Outcome: v.Outcome, Branch: v.Branch, Warning: v.Warning,
		}
	}
	return out, nil
}

// Changes are those of any task and not of this one alone: what another one saves can take the
// files of an old result away.
func (p emberVersions) Changes(pageapi.EmberTaskArgs) []plugin.Change {
	return []plugin.Change{p.emberChangesOf(func(s *ember.Snapshot) string {
		var of []any
		for _, t := range s.Tasks {
			of = append(of, t.ID, t.UpdatedAt.UnixNano())
		}
		text, _ := json.Marshal(of) // strings and numbers
		return string(text)
	})}
}

// emberVersion is the files of one result.
type emberVersion struct{ emberPrivate }

func (emberVersion) Normalize(a *pageapi.EmberVersionArgs) error { return checkTask(a.ID) }

func (p emberVersion) Read(ctx context.Context, a pageapi.EmberVersionArgs) (pageapi.EmberVersionFiles, error) {
	c, err := p.Ember.GetVersion(ctx, a.ID, uint32(a.Version))
	if err != nil {
		return pageapi.EmberVersionFiles{}, emberError(err)
	}
	root, err := p.versionRoot(ctx, a.ID)
	if err != nil {
		return pageapi.EmberVersionFiles{}, err
	}
	refused := p.leaveOutRefused(root, &c)
	out := pageapi.EmberVersionFiles{
		Base: savedSource(c.Base, c.BaseRef), Head: savedSource(c.Head, c.BaseRef), Files: comparedFiles(c.Files),
		Totals:    pageapi.CompareTotals{Files: c.TotalFiles, Added: c.TotalAdded, Deleted: c.TotalDeleted},
		Truncated: c.Truncated, SkippedNames: c.SkippedNames, RefusedFiles: refused, Error: c.Error,
	}
	for i := range out.Files {
		out.Files[i].BaseRevision, out.Files[i].HeadRevision = "", ""
	}
	return out, nil
}

// savedSource is a side of a saved comparison.
func savedSource(s project.ResolvedSource, baseRef string) pageapi.ResolvedSource {
	asked := pageapi.DiffSource{Kind: pageapi.DiffMergeBase}
	switch {
	case s.SHA == project.EmptyTree:
		asked.Kind = pageapi.DiffEmpty
	case s.Kind == project.SourceWorkingTree:
		asked.Kind = pageapi.DiffWorkingTree
	case s.Kind == project.SourceStaged:
		asked.Kind = pageapi.DiffIndex
	case s.Kind == project.SourceRef:
		asked.Kind, asked.Ref = pageapi.DiffRef, s.Label
	}
	return resolved(asked, s, baseRef)
}

// versionRoot is the folder that a task's files were in, to tell which of them no page may read.
// When its thread is gone nothing says where that was. It is then taken for the home folder, the
// only one where a name alone makes a file private.
func (d Deps) versionRoot(ctx context.Context, task string) (string, error) {
	if t, ok := d.Ember.Snapshot().Task(task); ok && t.ThreadID != "" {
		res, err := d.Thread.Get(ctx, connect.NewRequest(&v1.GetThreadRequest{Id: t.ThreadID}))
		if err == nil && res.Msg.GetThread().GetWorktreePath() != "" {
			return res.Msg.GetThread().GetWorktreePath(), nil
		}
	}
	return d.Files.Resolve("", "~")
}

// emberVersionFile is one file of a result.
type emberVersionFile struct{ emberPrivate }

func (emberVersionFile) Normalize(a *pageapi.EmberVersionFileArgs) error {
	if a.Path == "" {
		return errors.New("expected a file's path, as ember.task.version gives it")
	}
	return checkTask(a.ID)
}

func (p emberVersionFile) Read(ctx context.Context, a pageapi.EmberVersionFileArgs) (pageapi.EmberVersionFile, error) {
	root, err := p.versionRoot(ctx, a.ID)
	if err != nil {
		return pageapi.EmberVersionFile{}, err
	}
	c, err := p.Ember.GetVersion(ctx, a.ID, uint32(a.Version))
	if err != nil {
		return pageapi.EmberVersionFile{}, emberError(err)
	}
	// The old side of a file that was renamed is another file.
	paths := []string{a.Path}
	if i := slices.IndexFunc(c.Files, func(f project.CompareChange) bool { return f.Path == a.Path }); i >= 0 && c.Files[i].OldPath != "" {
		paths = append(paths, c.Files[i].OldPath)
	}
	for _, path := range paths {
		if err := p.Files.Check(filepath.Join(root, path)); err != nil {
			return pageapi.EmberVersionFile{}, fileError(err)
		}
	}
	s, err := p.Ember.GetVersionFile(ctx, a.ID, uint32(a.Version), a.Path)
	if err != nil {
		return pageapi.EmberVersionFile{}, emberError(err)
	}
	// Both sides go in one answer.
	return pageapi.EmberVersionFile{Base: savedSide(s.Old), Head: savedSide(s.New), Error: s.Error}, nil
}

// savedSide is one side of a saved file, with at most half of what an answer holds.
func savedSide(v project.FileVersion) pageapi.GitFileVersion {
	out := pageapi.GitFileVersion{Exists: v.Present, Revision: sideRevision(v.Revision), Size: int(v.Size), Binary: v.Binary, Submodule: v.Submodule, Truncated: v.Truncated}
	if !v.Present {
		return out
	}
	text := v.Contents
	if v.Truncated {
		text = wholeRunes(text)
	}
	if v.Binary || !utf8.Valid(text) {
		const most = contentsBytes / 2 / 4 * 3 // in base64
		if out.Contents = v.Contents[:min(len(v.Contents), most)]; out.Contents == nil {
			out.Contents = []byte{}
		}
		out.Truncated = out.Truncated || len(out.Contents) < len(v.Contents)
		return out
	}
	fitting := fitIn(text, contentsBytes/2)
	out.Truncated = out.Truncated || len(fitting) < len(text)
	s := string(fitting)
	out.Text = &s
	return out
}

// emberArchiveList is the chats from before a reset.
type emberArchiveList struct{ emberForUser }

func (emberArchiveList) Normalize(*pageapi.None) error { return nil }

func (p emberArchiveList) Read(context.Context, pageapi.None) (pageapi.EmberArchiveListResult, error) {
	list, err := p.Ember.ListArchives()
	if err != nil {
		return pageapi.EmberArchiveListResult{}, emberError(err)
	}
	out := pageapi.EmberArchiveListResult{Archives: make([]pageapi.EmberArchive, len(list))}
	for i, a := range list {
		out.Archives[i] = pageapi.EmberArchive{ID: a.ID, At: fromMillis(a.AtMs), Messages: a.Messages}
	}
	return out, nil
}

// Changes is a reset, the only thing that makes an archive.
func (p emberArchiveList) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{p.emberChangesOf(func(s *ember.Snapshot) string { return s.ResetID })}
}

// emberArchiveRead is a page of one of them.
type emberArchiveRead struct{ emberForUser }

func (emberArchiveRead) Normalize(a *pageapi.EmberArchiveArgs) error {
	if a.ID == "" {
		return errors.New("expected an archive's id")
	}
	return nil
}

func (p emberArchiveRead) Read(_ context.Context, a pageapi.EmberArchiveArgs) (pageapi.EmberArchivePage, error) {
	page, err := p.Ember.ReadArchive(a.ID, a.Offset)
	if err != nil {
		return pageapi.EmberArchivePage{}, emberError(err)
	}
	out := pageapi.EmberArchivePage{Messages: make([]pageapi.EmberArchivedMessage, len(page.Messages))}
	for i, m := range page.Messages {
		out.Messages[i] = pageapi.EmberArchivedMessage{At: fromMillis(m.AtMs), User: m.User, Text: m.Text}
	}
	if page.NextOffset != nil {
		out.NextOffset = *page.NextOffset
	}
	// Fifty long messages can be more than an answer holds.
	n, err := pageSize(out.Messages, len(out.Messages))
	if err != nil {
		return pageapi.EmberArchivePage{}, err
	}
	if n < len(out.Messages) {
		out.Messages, out.NextOffset = out.Messages[:n:n], a.Offset+n
	}
	return out, nil
}

// emberResetReview is what a reset would clear.
type emberResetReview struct{ emberForUser }

func (emberResetReview) Normalize(*pageapi.None) error { return nil }

// Read never has the token that the app's own review gives: with it whoever reads this could
// reset Ember.
func (p emberResetReview) Read(ctx context.Context, _ pageapi.None) (pageapi.EmberResetSummary, error) {
	r, err := p.Ember.CountReset(ctx)
	if err != nil {
		return pageapi.EmberResetSummary{}, emberError(err)
	}
	out := pageapi.EmberResetSummary{
		Enabled: r.Enabled, ThreadID: r.ThreadID, Messages: r.Messages, Memories: r.Memories, Requests: r.Requests, Tasks: r.Tasks,
		FollowUps: r.FollowUps, Questions: r.Questions, Timers: r.Timers, Proposals: r.Proposals, Blockers: make([]pageapi.EmberResetBlocker, len(r.Blockers)),
	}
	for i, b := range r.Blockers {
		out.Blockers[i] = pageapi.EmberResetBlocker(b)
	}
	return out, nil
}
