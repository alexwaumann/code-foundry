package plugin

import (
	"cmp"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Menu is what the app's menu offers of the plugins' commands for the item it belongs to:
// a thread's menu for the thread item (its id), a pull request's for the pull request
// (owner/name#123). Each command that lists the menu and is registered, whose when clause
// holds in the item's context (MenuContext), or is not known yet (a pull request's checks
// not fetched: available false, with why), grouped by plugin: the plugins by display name,
// the commands in the manifest's order. One whose clause does not hold is left out.
func (m *Manager) Menu(menu pageapi.PluginMenu, item string) []pageapi.PluginMenuGroup {
	out := []pageapi.PluginMenuGroup{}
	uctx := MenuContext(menu, item)
	snap := m.Snapshot()
	for _, p := range snap.Plugins {
		g := pageapi.PluginMenuGroup{Plugin: p.Name, DisplayName: p.DisplayName(), Commands: []pageapi.PluginMenuCommand{}}
		for _, spec := range p.Manifest.Commands {
			if item, ok := m.menuCommand(p.Name, spec, menu, uctx); ok {
				g.Commands = append(g.Commands, item)
			}
		}
		if len(g.Commands) > 0 {
			out = append(out, g)
		}
	}
	slices.SortStableFunc(out, func(a, b pageapi.PluginMenuGroup) int {
		return cmp.Or(cmp.Compare(strings.ToLower(a.DisplayName), strings.ToLower(b.DisplayName)), cmp.Compare(a.Plugin, b.Plugin))
	})
	return out
}

// menuCommand is spec as menu offers it in uctx; false when it does not.
func (m *Manager) menuCommand(plugin string, spec pluginsdk.CommandSpec, menu pageapi.PluginMenu, uctx command.Context) (pageapi.PluginMenuCommand, bool) {
	arg, ok := spec.MenuArg(menu)
	if !ok || !slices.Contains(spec.Menus, menu) {
		return pageapi.PluginMenuCommand{}, false
	}
	name := Prefix(plugin) + spec.Name
	// Registered: the plugin is enabled and its manifest went in (a disabled plugin's
	// commands are gone from the palette, and so from its menus).
	if _, ok := m.opts.Commands.Get(name); !ok {
		return pageapi.PluginMenuCommand{}, false
	}
	a := availability{ok: true}
	if spec.When != "" {
		p, err := m.predicate(spec.When)
		if err != nil {
			return pageapi.PluginMenuCommand{}, false
		}
		if a = m.evalPredicate(p, uctx); !a.ok && !a.unknown {
			return pageapi.PluginMenuCommand{}, false
		}
	}
	return pageapi.PluginMenuCommand{
		Name: name, Title: spec.Title, Confirm: spec.Confirm != "", Arg: arg.Name,
		Available: a.ok, Reason: a.reason,
	}, true
}

// MenuContext is the context a menu's commands are offered and run in: the thread's for a
// thread's menu, the pull request's alone for a pull request's. It is what a call gives
// when it names the item in the command's menu arg (ArgSpec.Context overlays it).
func MenuContext(menu pageapi.PluginMenu, item string) command.Context {
	if menu == pluginsdk.MenuPullRequest {
		return command.Context{ActivePullRequest: item}
	}
	return command.Context{ActiveThreadID: item}
}
