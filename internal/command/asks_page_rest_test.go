package command_test

import (
	"context"
	"path/filepath"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// pageRestDeps gives pageCallRegistry what the app's, the daemon's, the plugins', the terminals'
// and the pages' own actions need: an app with no update, a plugin demo that is installed and
// off, a plugin live that is on and has an update, and an exporter that writes what it is given.
func pageRestDeps(d *all.Deps, op string) {
	d.Update = &commandtest.Update{}
	d.Restart = func() {}
	d.Stop = func() error { return nil }
	d.OpenWindow = func() (string, error) { return "w-2", nil }
	d.Plugin = &commandtest.Plugin{Plugins: []*v1.Plugin{{Name: "demo", Dir: "/cf-test/plugins/demo"},
		{Name: "live", Dir: "/cf-test/plugins/live", Enabled: true}}}
	d.PluginRegistry = &commandtest.PluginRegistry{UpdateRes: []command.PluginUpdate{{Name: "live", CurrentVersion: "1.0.0", Version: "1.1.0", Registry: "main"}}}
	d.PageExport = func(context.Context, string) ([]byte, []string, error) { return []byte("<p>"), nil, nil }
	d.FileExports = pageExports{}
	// t-1 is s-1's shell, which terminal.send types in.
	d.Terminal = &commandtest.Terminal{Terminals: []*v1.Terminal{{Id: "t-1", Cwd: actFeat, Labels: termlabel.Shell("s-1", "r1", actFeat)}}}
	if op == "ember.open" { // a settings.set of ember.enabled would wait for it
		d.Ember = emberOn{}
	}
}

// emberOn is Ember on, with its thread s-2.
type emberOn struct{ command.EmberBackend }

func (emberOn) Snapshot() *ember.Snapshot {
	return &ember.Snapshot{Status: ember.Status{Enabled: true, ThreadID: "s-2"}}
}

// pageExports writes every export, where nothing was.
type pageExports struct{}

func (pageExports) ExportTarget(_ context.Context, dir, rel string) (command.ExportTarget, error) {
	return command.ExportTarget{Path: filepath.Join(dir, rel)}, nil
}

func (pageExports) ExportFile(_ context.Context, w command.ExportWrite) (command.ExportTarget, bool, error) {
	return command.ExportTarget{Path: filepath.Join(w.Dir, w.Rel), Size: int64(len(w.Contents))}, false, nil
}

func init() {
	for name, args := range map[string]map[string]string{
		"app.open":         {},
		"app.restart":      {},
		"app.update":       {},
		"daemon.stop":      {},
		"ember.open":       {"focus": "true"},
		"page.open":        {"path": actFeat + "/notes.html", "focus": "true"},
		"page.export":      {"path": actFeat + "/notes.html", "to": actFeat + "/out.html"},
		"artifact.attach":  {"path": actFeat + "/notes.html", "thread": "s-2"},
		"plugin.enable":    {"plugin": "demo"},
		"plugin.install":   {"ref": "/cf-test/src/demo"},
		"plugin.restart":   {"plugin": "live"},
		"plugin.uninstall": {"plugin": "demo"},
		"plugin.update":    {"plugin": "live"},
		"terminal.quick":   {"thread": "s-1", "run": "make test", "focus": "true"},
		"terminal.remove":  {"terminal": "t-1"},
		"terminal.send":    {"terminal": "t-1", "run": "make test"},
	} {
		pageCalls[name] = args
	}
}
