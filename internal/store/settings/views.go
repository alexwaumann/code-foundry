package settings

import (
	"errors"
	"regexp"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// viewFields are Plugins › Default views: a setting per view a plugin can draw, from the one
// table of them (pluginsdk.ViewRoles). The choice stays while its plugin is missing, off or
// failed. The GUI resolves it live.
func viewFields() []Field {
	fields := make([]Field, len(pluginsdk.ViewRoles))
	for i, role := range pluginsdk.ViewRoles {
		fields[i] = Field{
			Key: role.Setting, Group: GroupPlugins, Page: PagePlugins, Section: "views", Type: String, Title: role.Title,
			Description: role.Description,
			Default:     "", UserOnly: true, check: checkPluginView,
			bind: func(s *Settings) any {
				return func(kind string) {
					if s.Plugins.Views == nil {
						s.Plugins.Views = make(map[string]string, len(pluginsdk.ViewRoles))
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
		return errors.New("choose plugin.<name>.<surface> or leave empty for the original view")
	}
	return nil
}
