package command_test

import (
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// A script built for an earlier version that asks about a command by its name from before 1.0.0
// learns the name of now, as when it calls the old command.
func TestCommandListByAnEarlierName(t *testing.T) {
	_, err := command.NewRegistry().Catalog(command.CatalogQuery{Name: "plugin.get"})
	if err == nil || !strings.HasSuffix(err.Error(), "there is no command \"plugin.get\"; `plugin.get` is now `plugin.list <plugin>`") {
		t.Errorf("plugin.get: %v", err)
	}
}
