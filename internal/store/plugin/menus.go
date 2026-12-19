package plugin

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Menu is what the app's menu offers of the plugins' commands for the item it belongs to:
// a thread's menu for the thread item (its id), a pull request's for the pull request
// (owner/name#123). Each command that lists the menu and is registered, whose when clause
// holds in the item's context (menuContext), or is not known yet (a pull request's checks
// not fetched: available false, with why), grouped by plugin: the plugins by display name,
// the commands in the manifest's order. One whose clause does not hold is left out.
func (m *Manager) Menu(menu pageapi.PluginMenu, item string) []pageapi.PluginMenuGroup {
	out := []pageapi.PluginMenuGroup{}
	uctx := m.menuContext(menu, item)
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

// menuContext is the context a menu's commands are offered and run in: the thread's for a
// thread's menu (its place and workspace, as the app's window gives a thread's menu), the
// pull request's alone for a pull request's. The command's menu arg names the item too
// (ArgSpec.Context overlays it).
func (m *Manager) menuContext(menu pageapi.PluginMenu, item string) command.Context {
	if menu == pluginsdk.MenuPullRequest {
		return command.Context{ActivePullRequest: item}
	}
	uctx := command.Context{ActiveThreadID: item}
	if m.opts.Facts != nil {
		if t, ok := m.opts.Facts.Thread(item); ok {
			uctx.ActiveProjectID, uctx.ActiveWorktreePath, uctx.ActiveWorkspaceID = t.ProjectID, t.WorktreePath, t.WorkspaceID
		}
	}
	return uctx
}

// MenuItem is a menu's item and one of its commands, as a page names them: the command's
// whole name, the menu, and its thread's id or its pull request (owner/name#123).
type MenuItem struct {
	Command string
	Menu    pageapi.PluginMenu
	Item    string
}

// ByMenu provides an action that runs a command that Menu offers for an item, as the app's
// menus do: the item in the command's menu arg, in the item's context (menuContext). item
// names them from the action's arguments, checked against the declaration: an error is the
// page's. Whether Menu offers the command there is asked when it runs, and again once the
// user has said yes to its question: one that is not offered, or not available yet, is
// refused. The command asks the user what it asks anywhere, and the page gets its message.
func ByMenu[A any](op pageapi.ActionOp[A, pageapi.None], item func(*A) (MenuItem, error)) Provider {
	return Provider{op: op.Operation, act: func(m *Manager, call pageCall) (*PageAction, error) {
		args, err := checkedArgs[A](op.Operation, call, nil)
		if err != nil {
			return nil, err
		}
		it, err := item(&args)
		if err != nil {
			return nil, argumentError(err)
		}
		return &PageAction{key: keyOf(op.Operation, args), step: m.menuStep(op.Operation, it, false)}, nil
	}}
}

// menuStep runs it.Command for its item if Menu offers it there now.
func (m *Manager) menuStep(op pageapi.Operation, it MenuItem, agreed bool) actionStep {
	return func(ctx context.Context, by actionCaller) (stepResult, error) {
		c, err := m.offered(it)
		if err != nil {
			return stepResult{}, err
		}
		uctx := m.menuContext(it.Menu, it.Item)
		out, err := namedCommandStep(m, namedCommand{op: op, name: it.Command, context: &uctx}, map[string]string{c.Arg: it.Item}, agreed)(ctx, by)
		if err == nil && out.yes != nil {
			// What the user agreed to is checked again: the plugin may be gone by then.
			yes := out.yes
			out.yes = func(ctx context.Context, by actionCaller) (stepResult, error) {
				if _, err := m.offered(it); err != nil {
					return stepResult{}, err
				}
				return yes(ctx, by)
			}
		}
		return out, err
	}
}

// offered is it's command as Menu offers it for its item, or why it is not.
func (m *Manager) offered(it MenuItem) (pageapi.PluginMenuCommand, error) {
	for _, g := range m.Menu(it.Menu, it.Item) {
		for _, c := range g.Commands {
			if c.Name != it.Command {
				continue
			}
			if !c.Available {
				return c, pageapi.Errorf(pageapi.Unavailable, "%s is not available yet: %s", it.Command, c.Reason)
			}
			return c, nil
		}
	}
	what := "this thread"
	if it.Menu == pluginsdk.MenuPullRequest {
		what = "this pull request"
	}
	return pageapi.PluginMenuCommand{}, pageapi.Errorf(pageapi.NotFound, "%s is not offered for %s", it.Command, what)
}
