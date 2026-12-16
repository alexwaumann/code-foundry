package plugin

import (
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Every field that pageapi lists as one to select can be.
func TestListedPathsAreSelectable(t *testing.T) {
	for _, op := range pageapi.Resources() {
		for _, path := range op.Paths() {
			if _, err := selectionOf(op, []string{path}); err != nil {
				t.Error(err)
			}
		}
	}
}
