package daemon

import (
	"context"
	"errors"
	"log/slog"
)

// unregistered is what the project API runs once it forgot a project, before it replies
// (api.Project.WithAfterUnregister): the action store forgets the project's actions and
// runs and the workspaces drop it, as startActionCleanup and startWorkspaceProjects do
// when they hear the project store's event. Heard later, that event finds nothing left
// to do; done here, the reply already shows the project gone from them.
func unregistered(log *slog.Logger, runs actionRuns, ws workspaceMembers) func(ctx context.Context, projectID string) {
	return func(ctx context.Context, projectID string) {
		runs.ProjectRemoved(ctx, projectID)
		if err := ws.ProjectRemoved(ctx, projectID); err != nil && !errors.Is(err, context.Canceled) {
			log.Warn("drop an unregistered project from workspaces", "project", projectID, "err", err)
		}
	}
}
