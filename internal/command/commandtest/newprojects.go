package commandtest

import (
	"context"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// NewProjects is a fake command.NewProjectBackend. Err, when set, is returned by every call.
// Create answers a git project under /p; Publish answers the project with origin and
// the owner/name slug; Delete answers nothing.
type NewProjects struct {
	Calls
	Err error
	// DeletedParts are what Delete records its undo with, as the daemon's delete does (none for
	// untouched, the Add Project dialog's cleanup).
	DeletedParts []undo.Part
}

var _ command.NewProjectBackend = (*NewProjects)(nil)

// CreateProject is a call of Project.Create.
type CreateProject struct {
	Name string
}

// Create records the request.
func (f *NewProjects) Create(_ context.Context, name string) (*v1.Project, error) {
	f.record(CreateProject{name})
	if f.Err != nil {
		return nil, f.Err
	}
	return &v1.Project{Id: "repo-" + name, Name: name, Path: "/p/" + name, Git: true}, nil
}

// Publish records the request.
func (f *NewProjects) Publish(_ context.Context, p command.PublishProjectParams) (*v1.Project, error) {
	f.record(p)
	if f.Err != nil {
		return nil, f.Err
	}
	name := p.Name
	if name == "" {
		name = "demo"
	}
	return &v1.Project{Id: p.ProjectID, Name: "demo", Git: true,
		Remotes: []string{"origin"}, GithubSlug: strings.ToLower(p.Owner + "/" + name)}, nil
}

// DeleteProject is a call of Project.Delete.
type DeleteProject struct {
	ID        string
	Untouched bool
}

// Delete records the request, and the undo of DeletedParts unless untouched.
func (f *NewProjects) Delete(ctx context.Context, id string, untouched bool) error {
	f.record(DeleteProject{id, untouched})
	if f.Err != nil {
		return f.Err
	}
	if untouched {
		return nil
	}
	if err := undo.RecordPending(ctx, f.DeletedParts...); err != nil {
		return err
	}
	undo.Happened(ctx, f.DeletedParts...)
	return nil
}
