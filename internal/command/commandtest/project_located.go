package commandtest

import (
	"context"
	"fmt"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// Locate is a call of Project.Locate.
type Locate struct {
	ID, Path string
}

// Locatable is LocatableErr, nil when unset.
func (f *Project) Locatable(string) error { return f.LocatableErr }

// Locate records the request and returns the project with that id (from Projects) at path,
// with Left as the worktrees it left; NotFound for another id.
func (f *Project) Locate(_ context.Context, id, path string) (command.Located, error) {
	f.record(Locate{id, path})
	if f.Err != nil {
		return command.Located{}, f.Err
	}
	for _, p := range f.Projects {
		if p.GetId() == id {
			out := proto.CloneOf(p)
			out.Path = path
			return command.Located{Project: out, Left: f.Left}, nil
		}
	}
	return command.Located{}, connect.NewError(connect.CodeNotFound, fmt.Errorf("project %q", id))
}
