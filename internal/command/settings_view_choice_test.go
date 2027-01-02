package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/settings/settingstest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// withPlugins reads plugin.list as plugins (or fails with err), and everything else from rest.
type withPlugins struct {
	rest    command.DataBackend
	plugins []pageapi.PluginDetails
	err     error
}

func (d withPlugins) ReadData(ctx context.Context, q command.DataRequest) (json.RawMessage, error) {
	if q.Resource != "plugin.list" {
		return d.rest.ReadData(ctx, q)
	}
	if d.err != nil {
		return nil, d.err
	}
	return json.Marshal(pageapi.Plugins{Items: d.plugins})
}

// A view's setting takes only a surface that an installed plugin offers for that view, or nothing
// (settings reset puts the built-in back): the file's check is of the form alone, and the window would fall back. When the
// plugins cannot be read, the form is enough, as in a hand edit.
func TestSettingsSetViewChoice(t *testing.T) {
	projects := pageapi.PluginDetails{Name: "projects", Surfaces: []pageapi.PluginSurface{{ID: "page", Kind: "plugin.projects.page", BuiltInFor: "projects"}}}
	mine := pageapi.PluginDetails{Name: "mine", Surfaces: []pageapi.PluginSurface{
		{ID: "page", Kind: "plugin.mine.page", Provides: "projects"},
		{ID: "side", Kind: "plugin.mine.side"},
	}}
	for _, tt := range []struct {
		name, value string
		err         error
		wantErr     string
	}{
		{name: "a plugin that offers it", value: "plugin.mine.page"},
		{name: "the built-in's own surface", value: "plugin.projects.page"},
		{name: "no such plugin", value: "plugin.nosuch.page",
			wantErr: "plugins.projects_view: no plugin nosuch is installed; choose plugin.projects.page or plugin.mine.page, or `code-foundry settings reset plugins.projects_view` puts the built-in back"},
		{name: "a surface of another kind", value: "plugin.mine.side",
			wantErr: "plugins.projects_view: mine offers no view for “Projects”; choose plugin.projects.page or plugin.mine.page"},
		{name: "plugins cannot be read", value: "plugin.nosuch.page", err: errors.New("down")},
	} {
		t.Run(tt.name, func(t *testing.T) {
			store, err := settingstest.New(context.Background(), t.TempDir(), nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = store.Close() })
			reg := newRegistry()
			d := pageoptest.Deps()
			set := api.NewSettings(store)
			d.Settings = set
			reg.SetData(withPlugins{rest: pageData(t, d), plugins: []pageapi.PluginDetails{projects, mine}, err: tt.err})
			if err := command.RegisterSettings(reg, command.SettingsDeps{Settings: set}); err != nil {
				t.Fatal(err)
			}
			_, err = reg.Invoke(context.Background(), command.Context{}, "settings.set", map[string]string{"key": "plugins.projects_view", "value": tt.value})
			if tt.wantErr == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			var ae *command.ArgError
			if !errors.As(err, &ae) || !strings.Contains(err.Error(), tt.wantErr) {
				t.Fatalf("err = %v, want %q", err, tt.wantErr)
			}
		})
	}
}
