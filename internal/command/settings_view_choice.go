package command

import (
	"context"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// viewChoiceRefusal is what settings.set says of a view's setting (plugins.projects_view, ...) set
// to a surface that no installed plugin offers for that view: the settings file checks only the
// form plugin.<name>.<surface>, so a call could choose a plugin that is not there, and the window
// would fall back to the built-in with a notice. A hand edit of the file stays as lenient, and so
// does a call when the plugins cannot be read. nil for any other key, and for an empty value, which
// settings.set refuses by itself.
func viewChoiceRefusal(ctx context.Context, r *Registry, key, value string) error {
	if value == "" {
		return nil
	}
	var role *hostkit.ViewRole
	for _, v := range hostkit.ViewRoles() {
		if v.Setting == key {
			role = &v
			break
		}
	}
	if role == nil {
		return nil
	}
	list, err := readOperation[pageapi.Plugins](ctx, r, "plugin.list", nil)
	if err != nil {
		return nil
	}
	name, _, _ := strings.Cut(strings.TrimPrefix(value, "plugin."), ".")
	var choices []string
	installed := false
	for _, p := range list.Items {
		installed = installed || p.Name == name
		for _, s := range p.Surfaces {
			if s.Provides != role.Name && s.BuiltInFor != role.Name {
				continue
			}
			if s.Kind == value {
				return nil
			}
			choices = append(choices, s.Kind)
		}
	}
	instead := "`code-foundry settings reset " + key + "` puts the built-in back"
	if len(choices) > 0 {
		instead = "choose " + strings.Join(choices, " or ") + ", or " + instead
	}
	if !installed {
		return InvalidArg("value", "%s: no plugin %s is installed; %s", key, name, instead)
	}
	return InvalidArg("value", "%s: %s offers no view for “%s”; %s", key, name, role.Title, instead)
}
