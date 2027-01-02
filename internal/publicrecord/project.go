package publicrecord

import (
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Project is a project as project.list and the app's project events give it, and
// as a command that makes or changes one prints it.
func Project(p *v1.Project) pageapi.ProjectSummary {
	return pageapi.ProjectSummary{
		ID: p.GetId(), Path: p.GetPath(), Name: p.GetName(), DefaultBranch: p.GetDefaultBranch(), Repo: p.GetGithubSlug(), Remotes: remotesOf(p), Git: p.GetGit(),
		RegisteredAt: Time(p.GetRegisteredAt()), Error: p.GetError(), FolderGone: p.GetFolderGone(), OriginPath: p.GetOriginPath(), IncludeIgnored: p.GetIncludeIgnored(),
	}
}

// remotesOf is p's remotes, none as an empty list.
func remotesOf(p *v1.Project) []string {
	if r := p.GetRemotes(); r != nil {
		return r
	}
	return []string{}
}

// Workspace is a workspace as workspace.list and the app's workspace events give
// it, and as a command that makes or changes one prints it.
func Workspace(w *v1.Workspace) pageapi.WorkspaceSummary {
	return pageapi.WorkspaceSummary{
		ID: w.GetId(), Name: w.GetName(), ProjectIDs: w.GetMembers(), RootPath: w.GetRootPath(), RootMissing: w.GetRootMissing(),
		CreatedAt: Time(w.GetCreatedAt()), DefaultPrimary: w.GetDefaultPrimary(), ManagedDir: w.GetManagedDir(),
		Instructions: w.GetInstructions(), Skills: w.GetSkills(),
	}
}
