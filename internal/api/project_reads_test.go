package api

import (
	"context"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// compareReader answers one comparison. It has no method that changes a repository, and the
// other reads (the embedded nil) panic.
type compareReader struct {
	project.GitReader
	got project.CompareRequest
}

func (r *compareReader) CompareWorktree(_ context.Context, req project.CompareRequest) (project.WorktreeCompare, error) {
	r.got = req
	return project.WorktreeCompare{Files: []project.CompareChange{{Path: "a.go", Status: "M"}}}, nil
}

// The comparison RPCs run on a reader alone.
func TestCompareNeedsOnlyAReader(t *testing.T) {
	r := &compareReader{}
	h := gitReads{git: r}
	res, err := h.CompareWorktree(context.Background(), connect.NewRequest(&v1.CompareWorktreeRequest{ProjectId: "p", Path: "/code/p"}))
	if err != nil {
		t.Fatal(err)
	}
	if f := res.Msg.GetFiles(); len(f) != 1 || f[0].GetPath() != "a.go" {
		t.Errorf("files = %v", f)
	}
	if r.got.ProjectID != "p" || r.got.Path != "/code/p" {
		t.Errorf("asked for %+v", r.got)
	}
}
