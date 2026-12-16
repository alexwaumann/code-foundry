package daemon

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/update"
)

// The updater looks for a release and downloads it with the gh of advanced.gh_path.
func TestConfigureUpdater(t *testing.T) {
	src := &update.GhSource{}
	uo := update.Options{Source: src, Installer: update.ScriptInstaller{Repo: "o/r"}}
	var cfg settings.Settings
	cfg.Advanced.GhPath = "/opt/mine/gh"
	configureUpdater(&uo, cfg)
	inst := uo.Installer.(update.ScriptInstaller)
	if src.Gh != "/opt/mine/gh" || inst.Gh != "/opt/mine/gh" || inst.Repo != "o/r" {
		t.Errorf("source runs %q, installer %+v", src.Gh, inst)
	}
}
