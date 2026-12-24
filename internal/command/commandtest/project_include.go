package commandtest

import (
	"context"
	"fmt"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// SetIncludeIgnored is a call of Project.SetIncludeIgnored.
type SetIncludeIgnored struct {
	ID       string
	Patterns []string
}

// SetIncludeIgnored records the request and returns the project with that id (from
// Projects) with the patterns as given; NotFound for another id.
func (f *Project) SetIncludeIgnored(_ context.Context, id string, patterns []string) (*v1.Project, error) {
	f.record(SetIncludeIgnored{id, patterns})
	if f.Err != nil {
		return nil, f.Err
	}
	for _, p := range f.Projects {
		if p.GetId() == id {
			out := proto.CloneOf(p)
			out.IncludeIgnored = patterns
			return out, nil
		}
	}
	return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("project %q", id))
}
