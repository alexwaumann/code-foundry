package pageop

import (
	"context"
	"log/slog"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ProjectList, projectList{d}) })
}

// projectList is the registered projects, or one. Its parts cost apart to watch
// (plugin.Parted): a project is the store's record, which changes seldom, and its repository's
// activity is what the GitHub store's polls find, which comes after every poll. Who selects no
// activity is not woken by the polls.
type projectList struct{ Deps }

// projectPartRecord is project.list without the activity; "" is the whole of it.
const projectPartRecord = "record"

func (projectList) Normalize(a *pageapi.ProjectListArgs) error {
	a.Project = strings.TrimSpace(a.Project)
	return nil
}

// Part is the record for fields that leave out activity, else the whole.
func (projectList) Part(fields []string) string {
	if len(fields) == 0 {
		return ""
	}
	for _, f := range fields {
		if f == "items" || f == "items.activity" || strings.HasPrefix(f, "items.activity.") {
			return ""
		}
	}
	return projectPartRecord
}

func (p projectList) Read(ctx context.Context, a pageapi.ProjectListArgs) (pageapi.ProjectListResult, error) {
	return p.ReadPart(ctx, a, "")
}

func (p projectList) ReadPart(ctx context.Context, a pageapi.ProjectListArgs, part string) (pageapi.ProjectListResult, error) {
	var list []*v1.Project
	if a.Project != "" {
		one, err := plain(p.Project.Get(ctx, a.Project))
		if err != nil {
			return pageapi.ProjectListResult{}, err
		}
		list = []*v1.Project{one}
	} else {
		var err error
		if list, err = plain(p.Project.List(ctx)); err != nil {
			return pageapi.ProjectListResult{}, err
		}
	}
	out := ProjectListResult(list)
	if part == projectPartRecord {
		return out, nil
	}
	for i, item := range out.Items {
		if item.Repo == "" {
			continue
		}
		// The projects are worth having without it: one that GitHub cannot tell of has none.
		r, err := answer(p.Gh.GetRepoActivity(ctx, connect.NewRequest(&v1.GetRepoActivityRequest{RepoSlug: item.Repo})))
		if err != nil {
			slog.DebugContext(ctx, "project.list: no activity", "repo", item.Repo, "err", err)
			continue
		}
		activity := repoActivityOf(r)
		out.Items[i].Activity = &activity
	}
	return out, nil
}

func (p projectList) Changes(a pageapi.ProjectListArgs) []plugin.Change {
	return p.ChangesPart(a, "")
}

func (p projectList) ChangesPart(a pageapi.ProjectListArgs, part string) []plugin.Change {
	changes := []plugin.Change{p.projectChange(a.Project)}
	if part == projectPartRecord {
		return changes
	}
	// The repository of a project that is read.
	ours := func(slug string) bool {
		list, _ := p.Project.List(context.Background())
		return slices.ContainsFunc(list, func(pr *v1.Project) bool {
			return (a.Project == "" || pr.GetId() == a.Project) && pr.GetGithubSlug() == slug
		})
	}
	return append(changes,
		plugin.On(p.Bus, func(e gh.RepoActivityUpdated) bool { return ours(e.Slug) }),
		// What was merged lately is the dashboard's.
		plugin.On[gh.DashboardUpdated](p.Bus, nil),
		// A poll that found everything as it was moves only the time of the last fetch.
		plugin.On[gh.Polled](p.Bus, nil),
		p.anotherViewer(),
	)
}

// projectChange is a change of the project with this id, or of any for "". The store says it
// also for what no checkout shows, such as a new name.
func (d Deps) projectChange(id string) plugin.Change {
	return plugin.On(d.Bus, func(e project.Event) bool {
		switch e := e.(type) {
		case project.ProjectUpdated:
			return id == "" || e.Project.ID == id
		case project.ProjectRemoved:
			return id == "" || e.ID == id
		}
		return false
	})
}

// ProjectListResult is what a page gets of several projects, without their activity.
func ProjectListResult(list []*v1.Project) (out pageapi.ProjectListResult) {
	out.Items = []pageapi.ProjectListItem{}
	for _, p := range list {
		out.Items = append(out.Items, pageapi.ProjectListItem{ProjectSummary: ProjectSummary(p)})
	}
	return out
}

// ProjectSummary is what a page gets of a project, from a read and from an event.
func ProjectSummary(p *v1.Project) pageapi.ProjectSummary { return publicrecord.Project(p) }
