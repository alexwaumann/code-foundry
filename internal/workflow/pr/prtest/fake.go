// Package prtest provides an in-memory pr.Workflows for tests of code that uses it.
package prtest

import (
	"context"
	"fmt"

	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/operation/operationtest"
	"github.com/alexwaumann/code-foundry/internal/workflow/pr"
)

// Fake is a pr.Workflows whose operations finish at once (operationtest.Fake).
type Fake struct{ *operationtest.Fake }

var _ pr.Workflows = Fake{}

// Create implements pr.Workflows.
func (f Fake) Create(_ context.Context, o pr.CreateOptions) (operation.Op, error) {
	return f.Do(operation.KindPRCreate, o.WorktreePath, fmt.Sprintf("CreatePR %s title=%q body=%q draft=%v base=%q", o.WorktreePath, o.Title, o.Body, o.Draft, o.Base))
}

// Open implements pr.Workflows.
func (f Fake) Open(_ context.Context, path string) (operation.Op, error) {
	return f.Do(operation.KindPROpen, path, "OpenPR "+path)
}
