package settings

import (
	"errors"
	"regexp"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// viewFields are Plugins › Default views: a setting per view a plugin can draw, from the one
// table of them (hostkit.ViewRoles). The choice stays while its plugin is missing, off or
// failed. The GUI resolves it live.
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
