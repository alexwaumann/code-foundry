package daemon

import (
	"context"
	"log/slog"
	"maps"

	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// folderThreads is the thread store as a moved folder needs it.
type folderThreads interface {
	FolderMoved(ctx context.Context, from, to string) []string
}

// folderMoved is what follows a project's folder once the project store stored its move
// (project.Git.FollowMoves), before the reply and on a context the caller cannot end; again at the
// next start if the daemon stopped first. The threads in the folder take the new one
// (thread.Manager.FolderMoved) and so do the open tabs that show a file or a diff in it. A
// terminal's shell moved with the folder; a tab a thread keeps for later, or one closed, is left
// as it was and shows its file as gone.
func folderMoved(log *slog.Logger, threads folderThreads, l layoutstore.Store) func(ctx context.Context, projectID, from, to string) {
	return func(ctx context.Context, projectID, from, to string) {
		moved := threads.FolderMoved(ctx, from, to)
		tabs := movedTabs(ctx, log, l, from, to)
		log.Info("a project follows its moved folder", "project", projectID, "from", from, "to", to, "threads", len(moved), "tabs", tabs)
	}
}

// pathParams are the tab params that hold a path: a file tab's file, a diff tab's or a
// composer's checkout.
var pathParams = []string{"path", core.WorktreeParam}

// movedTabs points every open tab whose path param is at from, or inside it, at the same place
// under to, and returns how many it changed.
func movedTabs(ctx context.Context, log *slog.Logger, l layoutstore.Store, from, to string) int {
	n := 0
	for _, sp := range l.Snapshot().State.Spaces {
		for _, p := range core.Panes(sp.Root) {
			for _, tb := range p.Tabs {
				params := movedParams(tb.Params, from, to)
				if params == nil {
					continue
				}
				if _, ok := applyLayout(ctx, log, l, &core.SetTabParams{Tab: tb.ID, Params: params}); ok {
					n++
				}
			}
		}
	}
	return n
}

// movedParams is params with each path param moved from from to to, or nil when none was in it.
func movedParams(params map[string]string, from, to string) map[string]string {
	var out map[string]string
	for _, k := range pathParams {
		v, ok := params[k]
		if !ok {
			continue
		}
		if moved := project.MovedPath(v, from, to); moved != v {
			if out == nil {
				out = maps.Clone(params)
			}
			out[k] = moved
		}
	}
	return out
}
