package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestPluginRegistryCommands(t *testing.T) {
	hello := &v1.Plugin{Name: "hello", Version: "0.1.0", State: v1.PluginState_PLUGIN_STATE_DISABLED}
	browse := &v1.BrowsePluginsResponse{Platform: "darwin/arm64",
		Entries: []*v1.PluginIndexEntry{
			{Name: "hello", DisplayName: "Hello", Version: "0.1.1", Description: "Greets.", Available: true, Registry: "https://github.com/o/reg",
				Installed: hello, UpdateAvailable: true,
				Relation: v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_UPDATE},
			{Name: "jobs", DisplayName: "Jobs", Version: "1.0.0"},
		},
		Registries: []*v1.PluginRegistry{{Url: "https://github.com/o/reg", Plugins: 2, Cached: true, FetchedAt: timestamppb.Now()},
			{Url: "https://x.example/index.json", Error: "HTTP 502", Issues: []string{"plugins[0]: bad"}}},
	}
	tests := []struct {
		name        string
		cmd         string
		args        map[string]string
		confirmed   bool
		browse      *v1.BrowsePluginsResponse // instead of the two-registry browse
		install     *command.InstallPluginResult
		update      []command.PluginUpdate
		uninstall   *command.UninstallPluginResult
		threads     []*v1.Thread // the plugin's threads, which the uninstall confirm counts
		wantErr     string       // a ConfirmError's message prefix
		wantErrText string       // a substring of another error
		wantMsg     []string
		want        any
	}{
		{name: "search", cmd: "plugin.search", args: map[string]string{"fresh": "true"}, want: &v1.BrowsePluginsRequest{Refresh: true},
			wantMsg: []string{"NAME   VERSION                        INSTALLED       DESCRIPTION\nhello  0.1.1                          0.1.0 (update)  Greets.\njobs   1.0.0 (no darwin/arm64 build)  -", "registry https://github.com/o/reg: 2 plugin(s), fetched", "(cached)", "  error: HTTP 502", "  issue: plugins[0]: bad"}},
		{name: "search names another source's install", cmd: "plugin.search",
			browse: &v1.BrowsePluginsResponse{Platform: "darwin/arm64", Registries: []*v1.PluginRegistry{{Url: "https://github.com/o/reg"}},
				Entries: []*v1.PluginIndexEntry{{Name: "acme", Version: "2.0.0", Available: true,
					Installed: &v1.Plugin{Name: "acme", Version: "1.0.0"}, Relation: v1.PluginIndexRelation_PLUGIN_INDEX_RELATION_OTHER_SOURCE,
					InstalledFrom: "127.0.0.1:8765/index.json"}}},
			wantMsg: []string{"acme  2.0.0    1.0.0 (installed from 127.0.0.1:8765/index.json)"}},
		{name: "search with no registry configured", cmd: "plugin.search", browse: &v1.BrowsePluginsResponse{Platform: "darwin/arm64"},
			wantMsg: []string{"no plugin registry is configured; add one in Settings → Plugins → Registries"}},
		{name: "search shows what the read matched", cmd: "plugin.search", args: map[string]string{"query": "hello"},
			wantMsg: []string{"NAME   VERSION  INSTALLED       DESCRIPTION\nhello  0.1.1    0.1.0 (update)  Greets.\nregistry"}},
		{name: "search an empty registry", cmd: "plugin.search",
			browse:  &v1.BrowsePluginsResponse{Platform: "darwin/arm64", Registries: []*v1.PluginRegistry{{Url: "https://github.com/o/reg"}}},
			wantMsg: []string{"no plugins in the registries\nregistry https://github.com/o/reg: 0 plugin(s)"}},
		{name: "install", cmd: "plugin.install", args: map[string]string{"ref": "hello"}, want: command.InstallPluginParams{Ref: "hello"},
			install: &command.InstallPluginResult{Plugin: hello, Kind: "registry", Source: "https://github.com/o/reg", Version: "0.1.0", Changed: true, Warnings: []string{"unverified"}},
			wantMsg: []string{"installed hello 0.1.0 from https://github.com/o/reg\nwarning: unverified\ndisabled until you enable it: code-foundry plugin enable hello"}},
		{name: "install --enable asks, naming the registry", cmd: "plugin.install", args: map[string]string{"ref": "hello", "enable": "true"},
			wantErr: "Install Hello?\nVersion 0.1.1 from https://github.com/o/reg.\n\nIt can read your files and run programs as you."},
		{name: "install --enable of a release asks", cmd: "plugin.install", args: map[string]string{"ref": "o/hello", "enable": "true"},
			wantErr: "Install o/hello?\nFrom its GitHub releases.\n\nIt can read your files and run programs as you."},
		{name: "install --enable --force says what it replaces", cmd: "plugin.install", args: map[string]string{"ref": "o/hello", "enable": "true", "force": "true"},
			wantErr: "Install o/hello?\nFrom its GitHub releases.\n\nIt can read your files and run programs as you. If it takes the name of a plugin from another source, that plugin's secrets, data and threads are deleted."},
		{name: "watch is for a folder", cmd: "plugin.install", args: map[string]string{"ref": "hello", "watch": "true"}, confirmed: true, wantErrText: "--watch and --build are for a folder"},
		{name: "watch runs it", cmd: "plugin.install", args: map[string]string{"ref": "/src/hello", "enable": "false", "watch": "true"}, confirmed: true, wantErrText: "they go with --enable"},
		{name: "install --enable --yes", cmd: "plugin.install", args: map[string]string{"ref": "hello", "enable": "true", "force": "true"}, confirmed: true,
			want:    command.InstallPluginParams{Ref: "hello", Enable: true, Consent: true, Force: true},
			install: &command.InstallPluginResult{Plugin: &v1.Plugin{Name: "hello", Version: "0.1.1", Enabled: true, State: v1.PluginState_PLUGIN_STATE_STARTING}, Source: "s", Version: "0.1.1", PreviousVersion: "0.1.0", Changed: true},
			wantMsg: []string{"updated hello 0.1.0 → 0.1.1 from s\nenabled hello 0.1.1 (starting)"}},
		{name: "install already", cmd: "plugin.install", args: map[string]string{"ref": "hello"},
			install: &command.InstallPluginResult{Plugin: hello, Version: "0.1.0"}, wantMsg: []string{"hello 0.1.0 is installed already (--force reinstalls it)"}},
		{name: "install link", cmd: "plugin.install", args: map[string]string{"ref": "/src/hello"},
			install: &command.InstallPluginResult{Plugin: hello, Kind: "path", Source: "/src/hello", Version: "0.1.0", Changed: true}, wantMsg: []string{"linked /src/hello as dev plugin hello 0.1.0"}},
		{name: "update check", cmd: "plugin.update", args: map[string]string{"check": "true"}, want: commandtest.UpdatePlugins{Check: true},
			update:  []command.PluginUpdate{{Name: "hello", CurrentVersion: "0.1.0", Version: "0.1.1", Registry: "r"}},
			wantMsg: []string{"NAME   INSTALLED  AVAILABLE  REGISTRY\nhello  0.1.0      0.1.1      r\ninstall with: code-foundry plugin update [<name>]"}},
		{name: "update check with another source's newer version", cmd: "plugin.update", args: map[string]string{"check": "true"},
			update: []command.PluginUpdate{
				{Name: "hello", CurrentVersion: "0.1.0", Version: "0.1.1", Registry: "r"},
				{Name: "acme", CurrentVersion: "1.0.0", Version: "2.0.0", Registry: "https://github.com/o/reg", InstalledFrom: "127.0.0.1:8765/index.json"},
			},
			wantMsg: []string{"NAME   INSTALLED  AVAILABLE  REGISTRY\nhello  0.1.0      0.1.1      r\ninstall with: code-foundry plugin update [<name>]\n" +
				"not offered: acme 2.0.0 from https://github.com/o/reg (installed from 127.0.0.1:8765/index.json; `code-foundry plugin install acme --force` switches to it, deleting its secrets, data and consent)"}},
		{name: "update with only another source's", cmd: "plugin.update", args: map[string]string{"plugin": "acme"},
			update: []command.PluginUpdate{
				{Name: "acme", CurrentVersion: "1.0.0", Version: "2.0.0", Registry: "https://github.com/o/reg", InstalledFrom: "127.0.0.1:8765/index.json"},
			},
			wantMsg: []string{"every plugin is up to date\nnot offered: acme 2.0.0 from https://github.com/o/reg (installed from 127.0.0.1:8765/index.json;"}},
		{name: "update check with a version needing a newer Code Foundry", cmd: "plugin.update", args: map[string]string{"check": "true"},
			update: []command.PluginUpdate{
				{Name: "hello", CurrentVersion: "0.1.0", Version: "0.1.1", Registry: "r"},
				{Name: "linear", CurrentVersion: "1.2.0", Version: "1.4.0", Registry: "r", NeedsHost: "0.31.0", HostVersion: "0.29.2"},
			},
			wantMsg: []string{"NAME   INSTALLED  AVAILABLE  REGISTRY\nhello  0.1.0      0.1.1      r\ninstall with: code-foundry plugin update [<name>]\n" +
				"not offered: linear 1.4.0 needs Code Foundry 0.31.0 or newer; this is 0.29.2 (update Code Foundry first: code-foundry update)"}},
		{name: "update none", cmd: "plugin.update", wantMsg: []string{"every plugin is up to date"}},
		{name: "update", cmd: "plugin.update", args: map[string]string{"plugin": "hello"}, want: commandtest.UpdatePlugins{Name: "hello"},
			update: []command.PluginUpdate{
				{Name: "hello", CurrentVersion: "0.1.0", Version: "0.1.1", Updated: true},
				{Name: "jobs", Version: "2.0.0", Error: "sha256 mismatch"},
			},
			wantMsg: []string{"updated hello 0.1.0 → 0.1.1\njobs: update to 2.0.0 failed: sha256 mismatch"}},
		{name: "uninstall asks", cmd: "plugin.uninstall", args: map[string]string{"plugin": "hello"}, wantErr: "Uninstall hello?\nYou can install it again later."},
		{name: "uninstall purge asks", cmd: "plugin.uninstall", args: map[string]string{"plugin": "hello", "purge": "true"}, wantErr: "Uninstall hello?\nYou can install it again later. Its data, secrets and logs are deleted too, which cannot be undone."},
		{name: "uninstall", cmd: "plugin.uninstall", args: map[string]string{"plugin": "hello", "purge": "true"}, confirmed: true,
			want: commandtest.UninstallPlugin{Name: "hello", Purge: true}, wantMsg: []string{"uninstalled hello"}},
		{name: "uninstall asks with the threads it removes", cmd: "plugin.uninstall", args: map[string]string{"plugin": "hello"},
			threads: []*v1.Thread{{Id: "s-1"}, {Id: "s-2"}},
			wantErr: "Uninstall hello?\nYou can install it again later. It removes its 2 threads."},
		{name: "uninstall purge asks with the thread it removes", cmd: "plugin.uninstall", args: map[string]string{"plugin": "hello", "purge": "true"},
			threads: []*v1.Thread{{Id: "s-1"}},
			wantErr: "Uninstall hello?\nYou can install it again later. Its data, secrets and logs are deleted too, which cannot be undone. It removes its 1 thread."},
		{name: "uninstall reports the threads removed", cmd: "plugin.uninstall", args: map[string]string{"plugin": "hello"}, confirmed: true,
			uninstall: &command.UninstallPluginResult{Removed: "/p/hello", RemovedThreadIDs: []string{"s-1", "s-2"}},
			wantMsg:   []string{"uninstalled hello (removed /p/hello)\nremoved its 2 threads: s-1, s-2"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			br := browse
			if tt.browse != nil {
				br = tt.browse
			}
			b := &commandtest.PluginRegistry{BrowseRes: br, InstallRes: tt.install, UpdateRes: tt.update, UninstallRes: tt.uninstall}
			reg := newRegistry()
			// What the search matched is the read's: here every entry, but for a query, the first.
			found := pageapi.PluginCatalog{Entries: []pageapi.PluginOffer{}}
			for i, e := range br.GetEntries() {
				if tt.args["query"] == "" || i == 0 {
					found.Entries = append(found.Entries, pageapi.PluginOffer{Name: e.GetName()})
				}
			}
			commandtest.WithData(reg).Answer("plugin.search", found)
			if err := command.RegisterPluginRegistry(reg, b, nil, &commandtest.Thread{Others: tt.threads}); err != nil {
				t.Fatal(err)
			}
			var opts []command.InvokeOption
			if tt.confirmed {
				opts = append(opts, command.Confirmed(true))
			}
			res, err := reg.Invoke(context.Background(), command.Context{}, tt.cmd, tt.args, opts...)
			if tt.wantErrText != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErrText) {
					t.Fatalf("err = %v, want %q", err, tt.wantErrText)
				}
				return
			}
			if tt.wantErr != "" {
				var ce *command.ConfirmError
				if !errors.As(err, &ce) || !strings.HasPrefix(ce.Text(), tt.wantErr) {
					t.Fatalf("err = %v, want confirm %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			for _, w := range tt.wantMsg {
				if !strings.Contains(res.Message, w) {
					t.Errorf("message:\n%s\nwant:\n%s", res.Message, w)
				}
			}
			if tt.want != nil {
				reqs := b.Requests()
				if !commandtest.Equal(reqs[len(reqs)-1], tt.want) {
					t.Errorf("request %v, want %v", reqs[len(reqs)-1], tt.want)
				}
			}
		})
	}
}

// pluginData answers the read of plugin.list with plugins, or fails with err.
type pluginData struct {
	plugins []pageapi.PluginDetails
	err     error
}

func (d pluginData) ReadData(context.Context, command.DataRequest) (json.RawMessage, error) {
	js, err := json.Marshal(pageapi.Plugins{Items: d.plugins})
	return js, errors.Join(d.err, err)
}

// A plugin this Code Foundry cannot run is not up to date, whether or not the registries have
// a version for it.
func TestPluginUpdateNamesWhatWaits(t *testing.T) {
	const older = "Actions 0.2.0 was made for an older Code Foundry and needs an update"
	actions := pageapi.PluginDetails{Name: "gh-actions", State: "incompatible", NeedsUpdate: "plugin", Error: older}
	later := pageapi.PluginDetails{Name: "later", State: "incompatible", NeedsUpdate: "app", Error: "Later 3.0.0 was made for a newer Code Foundry: update Code Foundry to use it"}
	dev := pageapi.PluginDetails{Name: "mine", State: "incompatible", NeedsUpdate: "plugin", Error: "Mine", Dev: true}
	hello := pageapi.PluginDetails{Name: "hello", State: "running"}
	offer := func(name string) []command.PluginUpdate {
		return []command.PluginUpdate{{Name: name, CurrentVersion: "0.2.0", Version: "0.3.0", Updated: true}}
	}
	for _, tt := range []struct {
		name    string
		args    map[string]string
		plugins []pageapi.PluginDetails
		err     error
		update  []command.PluginUpdate
		want    string
	}{
		{name: "every one", plugins: []pageapi.PluginDetails{actions, dev, hello, later}, want: older + "; no version for this one is available yet\n" + later.Error},
		{name: "only listed", args: map[string]string{"check": "true"}, plugins: []pageapi.PluginDetails{actions}, want: older + "; no version for this one is available yet"},
		{name: "the one named", args: map[string]string{"plugin": "gh-actions"}, plugins: []pageapi.PluginDetails{actions, later}, want: older + "; no version for this one is available yet"},
		{name: "another one named", args: map[string]string{"plugin": "hello"}, plugins: []pageapi.PluginDetails{actions, hello}, want: "every plugin is up to date"},
		{name: "it was updated", plugins: []pageapi.PluginDetails{actions}, update: offer("gh-actions"), want: "updated gh-actions 0.2.0 → 0.3.0"},
		{name: "another was updated", plugins: []pageapi.PluginDetails{actions, hello}, update: offer("hello"), want: "updated hello 0.2.0 → 0.3.0\n" + older + "; no version for this one is available yet"},
		{name: "the list cannot be read", err: errors.New("no"), want: "every plugin is up to date"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			if err := command.RegisterPluginRegistry(reg, &commandtest.PluginRegistry{UpdateRes: tt.update}, nil, &commandtest.Thread{}); err != nil {
				t.Fatal(err)
			}
			reg.SetData(pluginData{plugins: tt.plugins, err: tt.err})
			res, err := reg.Invoke(t.Context(), command.Context{}, "plugin.update", tt.args)
			if err != nil || res.Message != tt.want {
				t.Errorf("message %q, %v; want %q", res.Message, err, tt.want)
			}
		})
	}
}

// A built-in is refused at once: a question whose yes the daemon would then refuse says what
// cannot be done, and an ordinary plugin is still asked.
func TestPluginUninstallBuiltInAsksNothing(t *testing.T) {
	refused := errors.New("projects comes with Code Foundry and draws one of its views, so it cannot be uninstalled")
	for _, tt := range []struct {
		name    string
		builtIn bool
		asks    bool
	}{
		{name: "built-in", builtIn: true, asks: false},
		{name: "ordinary", builtIn: false, asks: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			b := &commandtest.PluginRegistry{BrowseRes: &v1.BrowsePluginsResponse{}}
			if tt.builtIn {
				b.Err = refused
			}
			reg := newRegistry()
			reg.SetData(pluginData{plugins: []pageapi.PluginDetails{{Name: "projects", State: "running", BuiltIn: tt.builtIn}}})
			if err := command.RegisterPluginRegistry(reg, b, nil, &commandtest.Thread{}); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(context.Background(), command.Context{}, "plugin.uninstall", map[string]string{"plugin": "projects"})
			var ce *command.ConfirmError
			if got := errors.As(err, &ce); got != tt.asks {
				t.Fatalf("asked = %v (err %v), want %v", got, err, tt.asks)
			}
			if !tt.asks && !errors.Is(err, refused) {
				t.Errorf("err = %v, want the daemon's refusal", err)
			}
		})
	}
}
