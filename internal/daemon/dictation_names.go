package daemon

import (
	"cmp"
	"context"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// maxNamedThreads is how many of a project's threads give names, the last ones worked in.
const maxNamedThreads = 20

// nameSources is where dictation finds a project's names for dictation.project_names
// (docs/notes/dictation-vocabulary.md): what the daemon holds already, and the file index's list.
type nameSources struct {
	projects func() *project.Snapshot
	threads  func() *thread.Snapshot
	files    func(ctx context.Context, sources []fsx.Source) (lists [][]fsx.FileEntry, includeCapped bool, err error)
	// include is the files.include_ignored setting, so that the list is the one file search has.
	include func() []string
}

// names is words of the names in the project at is in, the best first. Outside the app that is the
// project of the thread worked in last: the words only make Whisper expect a spelling, and what is
// dictated into another app beside Code Foundry is mostly about the work in it. A thread without a
// project has none.
func (n nameSources) names(ctx context.Context, at dictation.Place) []string {
	threads := n.recentThreads()
	id := at.ProjectID
	var here thread.Thread // the thread dictated into, or the last one
	switch {
	case at.ThreadID != "":
		t, ok := n.threads().Thread(at.ThreadID)
		if !ok {
			return nil
		}
		here, id = t, t.ProjectID
	case id == "":
		i := slices.IndexFunc(threads, func(t thread.Thread) bool { return t.ParentID == "" && t.ProjectID != "" })
		if i < 0 {
			return nil
		}
		here, id = threads[i], threads[i].ProjectID
	}
	p, ok := n.projects().Project(id)
	if !ok {
		return nil
	}

	var src dictate.NameSources
	add := func(t thread.Thread) {
		if !t.NameProvisional { // that is the start of a prompt, no title
			src.Titles = append(src.Titles, t.Name)
		}
		branch := t.Branch
		if w, ok := n.projects().Worktree(id, t.WorktreePath); ok && w.Branch != p.DefaultBranch {
			branch = cmp.Or(w.Branch, branch)
		}
		src.Branches = append(src.Branches, branch)
	}
	if here.ID != "" {
		add(here)
	}
	for _, t := range threads {
		if len(src.Branches) == maxNamedThreads {
			break
		}
		if t.ID != here.ID && slices.Contains(t.ProjectIDs, id) {
			add(t)
		}
	}

	dir := p.Path
	if here.ProjectID == id && here.WorktreePath != "" {
		dir = here.WorktreePath
	}
	lists, _, err := n.files(ctx, []fsx.Source{{Dir: dir, Git: p.Git, Name: p.Name, Include: fsx.MergeIncludes(n.include(), p.IncludeIgnored)}})
	if err == nil {
		for _, f := range lists[0] {
			src.Files = append(src.Files, f.Path)
		}
	}
	return dictate.CandidateNames(src)
}

// recentThreads is the threads that are not archived, the last one worked in first.
func (n nameSources) recentThreads() []thread.Thread {
	snap := n.threads()
	if snap == nil {
		return nil
	}
	out := slices.DeleteFunc(slices.Clone(snap.Threads), func(t thread.Thread) bool { return !t.ArchivedAt.IsZero() })
	slices.SortStableFunc(out, func(a, b thread.Thread) int { return b.LastActivityAt.Compare(a.LastActivityAt) })
	return out
}
