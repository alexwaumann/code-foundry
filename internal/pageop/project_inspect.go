package pageop

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ProjectInspect, projectInspect{d}) })
}

// projectInspect is what the app's Add Project dialog asks about a folder.
type projectInspect struct{ Deps }

func (projectInspect) Normalize(a *pageapi.ProjectInspectArgs) error {
	if a.Path == "" {
		return errors.New("expected a folder's path")
	}
	return nil
}

func (p projectInspect) Read(ctx context.Context, a pageapi.ProjectInspectArgs) (pageapi.InspectedFolder, error) {
	res, err := answer(p.Project.InspectFolder(ctx, connect.NewRequest(&v1.InspectFolderRequest{Path: a.Path})))
	if err != nil {
		return pageapi.InspectedFolder{}, err
	}
	out := pageapi.InspectedFolder{Path: res.GetPath(), Git: res.GetIsRepo(), ChildRepos: []pageapi.FolderRepository{}}
	for _, r := range res.GetChildRepos() {
		out.ChildRepos = append(out.ChildRepos, pageapi.FolderRepository{Path: r.GetPath(), Name: r.GetName()})
	}
	return out, nil
}
