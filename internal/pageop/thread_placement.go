package pageop

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadPlacement, threadPlacement{d}) })
}

// threadPlacement is where a new thread would work.
type threadPlacement struct{ Deps }

func (threadPlacement) Normalize(a *pageapi.ThreadPlacementArgs) error {
	if len(a.Projects) == 0 {
		return errors.New("name at least one project with projects")
	}
	return nil
}

func (p threadPlacement) Read(ctx context.Context, a pageapi.ThreadPlacementArgs) (out pageapi.PlacementReport, err error) {
	res, err := answer(p.Thread.CheckPlacement(ctx, connect.NewRequest(&v1.CheckPlacementRequest{ProjectIds: a.Projects, Branch: a.Branch, CheckoutMode: a.Checkout})))
	if err != nil {
		return out, err
	}
	return publicrecord.Placement(res), nil
}
