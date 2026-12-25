package command_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// A script built for an earlier version that asks about a read by its name from before 1.0.0
// learns the name of now, as an old command does.
func TestDataListByAnEarlierName(t *testing.T) {
	r, _ := dataRegistry(t)
	_, err := r.Invoke(t.Context(), command.Context{}, "data.list", map[string]string{"resource": "plugin.get", "paths": "true"})
	if !errors.Is(err, command.ErrInvalidArgs) ||
		!strings.HasSuffix(err.Error(), "there is no resource \"plugin.get\"; `plugin.get` is now `plugin.list <plugin>`") {
		t.Errorf("plugin.get: %v", err)
	}
}
