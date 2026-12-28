package settings

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// viewFields are Plugins › Default views: a setting per view a plugin can draw, from the one
// table of them (hostkit.ViewRoles). The choice stays while its plugin has crashed, failed to
// start, is being updated or is missing at start, and the built-in stands in meanwhile; the GUI
// resolves it live. The user turning the plugin off or removing it clears it
// (ForgetPluginViews), so that turning it on again does not choose it again.
func viewFields() []Field {
	roles := hostkit.ViewRoles()
	fields := make([]Field, len(roles))
	for i, role := range roles {
		fields[i] = Field{
			Key: role.Setting, Group: GroupPlugins, Page: PagePlugins, Section: "views", Type: String, Title: role.Title,
			Description: role.Description,
			Default:     "", UserOnly: true, check: checkPluginView,
			bind: func(s *Settings) any {
				return func(kind string) {
					if s.Plugins.Views == nil {
						s.Plugins.Views = make(map[string]string, len(roles))
					}
					s.Plugins.Views[role.Name] = kind
				}
			},
		}
	}
	return fields
}

var pluginViewPattern = regexp.MustCompile(`^plugin\.[a-z][a-z0-9]*(-[a-z0-9]+)*\.[a-z][a-z0-9]*(-[a-z0-9]+)*$`)

func checkPluginView(v string) error {
	if v != "" && !pluginViewPattern.MatchString(v) {
		return errors.New("choose plugin.<name>.<surface> or leave empty for Code Foundry's own view")
	}
	return nil
}

// ForgetPluginViews puts every view chosen for plugin name back on the built-in, in the file and
// so in every window: the user turned the plugin off or removed it (plugin.Options.TurnedOff). It
// returns the titles of those views, none when it was chosen for none.
func (s *Store) ForgetPluginViews(_ context.Context, name string) ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	prefix := "plugin." + name + "."
	partial := map[string]string{}
	var titles []string
	for _, role := range hostkit.ViewRoles() {
		if strings.HasPrefix(s.raw[role.Setting], prefix) {
			partial[role.Setting] = ""
			titles = append(titles, role.Title)
		}
	}
	if len(partial) == 0 {
		return nil, nil
	}
	if _, err := s.updateLocked(partial); err != nil {
		return nil, err
	}
	return titles, nil
}
