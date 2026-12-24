package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadSnoozeEvents, threadSnoozeEvents{d}) })
}

// threadSnoozeEvents is what a thread can be snoozed until.
type threadSnoozeEvents struct{ Deps }

func (threadSnoozeEvents) Normalize(a *pageapi.ThreadIDArgs) error { return needID(&a.ID) }

func (p threadSnoozeEvents) Read(ctx context.Context, a pageapi.ThreadIDArgs) (out pageapi.SnoozeChoices, err error) {
	res, err := plain(p.Thread.SnoozeEvents(ctx, a.ID))
	if err != nil {
		return out, err
	}
	return publicrecord.SnoozeChoices(res), nil
}
