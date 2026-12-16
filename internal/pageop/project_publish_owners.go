package pageop

import (
	"context"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider {
		return plugin.OneShot(pageapi.ProjectPublishOwners, projectPublishOwners{d})
	})
}

// projectPublishOwners is the app's list of accounts for a new repository.
type projectPublishOwners struct{ Deps }

func (projectPublishOwners) Normalize(*pageapi.PublishOwnersArgs) error { return nil }

func (p projectPublishOwners) Read(ctx context.Context, a pageapi.PublishOwnersArgs) (pageapi.PublishOwners, error) {
	res, err := answer(p.Project.ListPublishOwners(ctx, connect.NewRequest(&v1.ListPublishOwnersRequest{AllowStale: a.AllowStale})))
	if err != nil {
		return pageapi.PublishOwners{}, err
	}
	out := pageapi.PublishOwners{Stale: res.GetStale()}
	for _, o := range res.GetOwners() {
		owner := pageapi.PublishOwner{Login: o.GetLogin(), Kind: pageapi.OwnerUser, Known: o.GetKnown()}
		if o.GetKind() == v1.PublishOwnerKind_PUBLISH_OWNER_KIND_ORGANIZATION {
			owner.Kind = pageapi.OwnerOrganization
		}
		for _, v := range o.GetAllowed() {
			owner.Allowed = append(owner.Allowed, pageapi.RepoVisibility(strings.ToLower(strings.TrimPrefix(v.String(), "REPOSITORY_VISIBILITY_"))))
		}
		out.Owners = append(out.Owners, owner)
	}
	return out, nil
}
