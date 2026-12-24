package pageop

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/listpage"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The artifacts. The commands of the same names do the actions and open the tab.

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ArtifactList, artifactList{d}) })
	provide(func(Deps) plugin.Provider { return plugin.ByCommand(pageapi.ArtifactEdit, nil, nil) })
	provide(func(Deps) plugin.Provider { return plugin.ByCommand(pageapi.ArtifactSave, nil, nil) })
	provide(func(Deps) plugin.Provider { return plugin.ByCommand(pageapi.ArtifactDelete, nil, nil) })
	provide(func(Deps) plugin.Provider { return plugin.ByCommand(pageapi.ThreadArtifactLink, nil, nil) })
	provide(func(Deps) plugin.Provider { return plugin.ToOwnTab(pageapi.ArtifactOpen, nil) })
}

// Artifacts are the records (artifact.Store).
type Artifacts interface{ Snapshot() *artifact.Snapshot }

// artifactList is artifact.list.
type artifactList struct{ Deps }

func (artifactList) Normalize(a *pageapi.ArtifactListArgs) error {
	for _, s := range []*string{&a.Artifact, &a.Thread, &a.Project, &a.After} {
		*s = strings.TrimSpace(*s)
	}
	return limited(&a.Limit, 50, 200)
}

func (p artifactList) Read(ctx context.Context, a pageapi.ArtifactListArgs) (out pageapi.ArtifactListResult, err error) {
	all := p.Artifacts.Snapshot()
	if a.Artifact != "" {
		if rec := all.Get(a.Artifact); rec == nil || !rec.Listed() {
			return out, pageapi.Errorf(pageapi.NotFound, "no artifact with the id %q", a.Artifact)
		}
	}
	if a.Thread != "" {
		if _, err := p.Threads.thread(a.Thread); err != nil {
			return out, err
		}
	}
	project := ""
	if a.Project != "" {
		// The threads' list knows what names a project.
		s, err := p.Threads.Select(ctx, thread.ListOptions{Project: a.Project, Limit: 1})
		if err != nil {
			return out, storeError(err)
		}
		project = s.Options.Project
	}
	found := []*artifact.Artifact{}
	for _, rec := range all.Artifacts {
		if rec.Listed() && (a.Artifact == "" || rec.ID == a.Artifact) && (a.Thread == "" || rec.LinkedBy(a.Thread)) &&
			(project == "" || slices.Contains(rec.ProjectIDs, project)) && (a.Saved == nil || rec.Saved == *a.Saved) {
			found = append(found, rec)
		}
	}
	page, next, err := listpage.After(found, func(r *artifact.Artifact) (time.Time, string) { return r.UpdatedAt, r.ID }, a.After, int(*a.Limit))
	if err != nil {
		return out, pageapi.Errorf(pageapi.Invalid, "%s", err)
	}
	out = pageapi.ArtifactListResult{Items: make([]pageapi.Artifact, len(page)), More: next != "", Next: next}
	for i, rec := range page {
		if a.Artifact != "" {
			out.Items[i] = publicrecord.ArtifactWithVersions(rec)
		} else {
			out.Items[i] = publicrecord.Artifact(rec)
		}
	}
	return out, nil
}

func (p artifactList) Changes(a pageapi.ArtifactListArgs) []plugin.Change {
	changes := []plugin.Change{plugin.On(p.Bus, func(e artifact.Changed) bool { return a.Artifact == "" || slices.Contains(e.IDs, a.Artifact) })}
	if a.Project != "" {
		// What its name stands for.
		changes = append(changes, plugin.On(p.Bus, func(project.Event) bool { return true }))
	}
	if a.Thread != "" {
		changes = append(changes, plugin.On(p.Bus, func(e thread.Event) bool {
			gone, ok := e.(thread.Removed)
			return ok && gone.ID == a.Thread
		}))
	}
	return changes
}
