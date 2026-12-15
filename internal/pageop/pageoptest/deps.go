// Package pageoptest has what a test of page operations needs.
package pageoptest

import (
	"context"

	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

// Deps are enough to make the providers. A test replaces what its operations use: no service
// here answers anything, and a page may read every file.
func Deps() pageop.Deps {
	b := bus.New()
	none := func(string) bool { return false }
	return pageop.Deps{
		Bus: b, Git: projecttest.NewGitStatuses(b),
		Files: &fsx.Reader{Refused: none, Sweep: func() func(string) bool { return none }}, Links: &preview.PageLinks{},
		Gh: codefoundryv1connect.UnimplementedGhServiceHandler{}, Thread: codefoundryv1connect.UnimplementedThreadServiceHandler{},
		Project: codefoundryv1connect.UnimplementedProjectServiceHandler{}, Workspace: codefoundryv1connect.UnimplementedWorkspaceServiceHandler{},
		ThreadPullRequest: func(context.Context, string) (string, int, bool) { return "", 0, false },
		Checkout:          func(string) (string, string, string) { return "", "", "" },
	}
}
