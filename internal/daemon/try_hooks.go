package daemon

import (
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// What a try build (scripts/try, -tags cftry: try.go) changes in the daemon. Both are nil in
// every other build, the released one too.
var (
	// tryGitHub is the stand-in GitHub of the home p, for a daemon whose Options name none.
	tryGitHub func(p paths.Paths) func(*gh.Options)
	// trySecrets keeps the plugin secrets of service in the home rather than the Keychain, so
	// that a try leaves nothing outside its folder.
	trySecrets func(p paths.Paths, service string) plugin.SecretStore
	// tryTrash is where what the user deletes goes, a folder of the home rather than the
	// user's Trash.
	tryTrash func(p paths.Paths) func(path string) (string, error)
)

// pluginSecrets is where the plugin secrets of service are kept: the login Keychain.
func pluginSecrets(p paths.Paths, service string) plugin.SecretStore {
	if trySecrets != nil {
		return trySecrets(p, service)
	}
	return plugin.Keychain{Service: service}
}
