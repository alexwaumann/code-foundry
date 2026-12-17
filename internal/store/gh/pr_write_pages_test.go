package gh_test

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/daemon/daemontest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// What a page shows after each write to GitHub: see daemontest. It is here for the fake GitHub.
func TestPullRequestActions(t *testing.T) {
	daemontest.Run(t, gh.NewFakeGitHub(), daemontest.PullRequests)
}
