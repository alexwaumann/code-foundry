package api

import (
	"context"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// Locatable is why Locate would refuse the project whatever folder it is given
// (project.Registry.Locatable): nil when a folder may be asked for.
func (h *Project) Locatable(id string) error {
	if err := h.projects.Locatable(id); err != nil {
		return projectError(err)
	}
	return nil
}

// Locate points a project at the folder it moved to (project.Registry.Locate). The path is what
// a user typed: "~" expands to home.
func (h *Project) Locate(ctx context.Context, id, path string) (command.Located, error) {
	if path != "" {
		p, err := command.ExpandPath(path)
		if err != nil {
			return command.Located{}, connect.NewError(connect.CodeInvalidArgument, err)
		}
		path = p
	}
	// The threads and tabs follow in the store, as soon as the move is stored (project.Git.FollowMoves).
	r, err := h.projects.Locate(ctx, id, path)
	if err != nil {
		return command.Located{}, projectError(err)
	}
	out := command.Located{Project: projectToProto(r.Project)}
	for _, l := range r.Left {
		out.Left = append(out.Left, command.LeftWorktree{Path: l.Path, Why: l.Why})
	}
	return out, nil
}
