package commandtest

import (
	"context"
	"fmt"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// RenameProject is a call of Project.Rename.
type RenameProject struct {
	ID, Name string
}

// Rename records the request and returns the project with that id (from Projects)
// under the new name; NotFound for another id.
func (f *Project) Rename(_ context.Context, id, name string) (*v1.Project, error) {
	f.record(RenameProject{id, name})
	if f.Err != nil {
		return nil, f.Err
	}
	for _, p := range f.Projects {
		if p.GetId() == id {
			out := proto.CloneOf(p)
			out.Name = name
			return out, nil
		}
	}
	return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("project %q", id))
}
