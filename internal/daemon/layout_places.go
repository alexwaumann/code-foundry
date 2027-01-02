package daemon

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// Projects tabs and the projects and workspaces they show. The layout store never looks at
// projects or workspaces; the daemon tells it:
//
//   - a project is unregistered (project.ProjectRemoved): a Projects tab on its page goes back to
//     the overview, its project param cleared and the worktree that goes with it too;
//   - a workspace is removed (workspace.Removed): a Projects tab on its page does the same;
//   - at start, and after the bus dropped events, a tab on a project or workspace that is not
//     there does too, but only against a list that is known: a store with no snapshot, or an
//     empty list, clears nothing (an empty list is as likely a list not read as one emptied).
//
// A project whose folder is gone is still registered, so its tab keeps it. A cleared tab is no
// error: it shows the overview, and an undo that brings the project back finds it there.
// Without this a tab kept the id of what was gone when no window showed it at the time: the
// window's context named a project that no longer exists, and commands were offered for it.

// placeParams are the Projects tab's params that name a place, each with those that go with it.
var placeParams = map[string][]string{
	command.ViewProjectsProjectParam:   {command.ViewProjectsWorktreeParam},
	command.ViewProjectsWorkspaceParam: nil,
}

// startLayoutPlaces clears the Projects tabs' places that went: the ones gone already now, then
// each one the project and workspace stores remove. The returned func stops it.
func startLayoutPlaces(ctx context.Context, log *slog.Logger, l layoutstore.Store, projects func() *project.Snapshot, workspaces func() *workspace.Snapshot, b *bus.Bus) func() {
	ctx, cancel := context.WithCancel(ctx)
	projectEvents := bus.Subscribe[project.Event](b, 256)
	workspaceEvents := bus.Subscribe[workspace.Event](b, 256)
	clear := func(param, id string) {
		for _, op := range clearPlace(l.Snapshot().State, param, func(v string) bool { return v == id }) {
			applyPlaceOp(ctx, log, l, op)
		}
	}
	sweep := func() {
		for _, op := range sweepPlaces(l.Snapshot().State, projects(), workspaces()) {
			applyPlaceOp(ctx, log, l, op)
		}
	}
	sweep()
	var wg sync.WaitGroup
	wg.Go(func() {
		defer projectEvents.Close()
		defer workspaceEvents.Close()
		for {
			select {
			case <-ctx.Done():
				return
			case ev, open := <-projectEvents.C():
				if !open {
					return
				}
				if projectEvents.Missed() {
					sweep()
				} else if e, ok := ev.(project.ProjectRemoved); ok {
					clear(command.ViewProjectsProjectParam, e.ID)
				}
			case ev, open := <-workspaceEvents.C():
				if !open {
					return
				}
				if workspaceEvents.Missed() {
					sweep()
				} else if e, ok := ev.(workspace.Removed); ok {
					clear(command.ViewProjectsWorkspaceParam, e.ID)
				}
			}
		}
	})
	return func() {
		cancel()
		wg.Wait()
	}
}

// applyPlaceOp applies one of the ops; a tab that went meanwhile is nothing to do.
func applyPlaceOp(ctx context.Context, log *slog.Logger, l layoutstore.Store, op core.Op) {
	if _, err := l.Apply(ctx, op, layoutstore.ApplyOptions{}); err != nil && !errors.Is(err, core.ErrNotFound) &&
		!errors.Is(err, layoutstore.ErrClosed) && ctx.Err() == nil {
		log.Warn("layout: clear a Projects tab's place that went", "err", err)
	}
}

// sweepPlaces are the ops that clear every Projects tab's place that projects or workspaces do
// not have. A list that is not known (nil, or empty) clears nothing of its kind.
func sweepPlaces(st *core.State, projects *project.Snapshot, workspaces *workspace.Snapshot) []core.Op {
	var ops []core.Op
	if projects != nil && len(projects.Projects) > 0 {
		ops = append(ops, clearPlace(st, command.ViewProjectsProjectParam, func(id string) bool {
			_, ok := projects.Project(id)
			return !ok
		})...)
	}
	if workspaces != nil && len(workspaces.Workspaces) > 0 {
		ops = append(ops, clearPlace(st, command.ViewProjectsWorkspaceParam, func(id string) bool {
			_, ok := workspaces.Workspace(id)
			return !ok
		})...)
	}
	return ops
}

// clearPlace are the ops that take param, and the params that go with it, off every open Projects
// tab whose param gone says went.
func clearPlace(st *core.State, param string, gone func(id string) bool) []core.Op {
	if st == nil {
		return nil
	}
	var ops []core.Op
	for _, sp := range st.Spaces {
		for _, p := range core.Panes(sp.Root) {
			for _, tb := range p.Tabs {
				id := tb.Params[param]
				if tb.Kind != tabKindProjects || id == "" || !gone(id) {
					continue
				}
				params := maps.Clone(tb.Params)
				delete(params, param)
				for _, with := range placeParams[param] {
					delete(params, with)
				}
				ops = append(ops, &core.SetTabParams{Tab: tb.ID, Params: params})
			}
		}
	}
	return ops
}

// tabKindProjects is the Projects tab's kind (internal/layout's kinds).
const tabKindProjects = "projects"
