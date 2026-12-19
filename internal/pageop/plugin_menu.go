package pageop

import (
	"context"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The plugins' commands that a thread's or a pull request's menu offers (plugin.Manager.Menu),
// and running one of them for that thread or pull request, as the app's own menus do, so that a
// page that stands in for one of the app's views offers the same.

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PluginMenuCommands, pluginMenu{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.ByMenu(pageapi.PluginMenuRun, d.menuRun) })
}

// pluginMenu is what a thread's or a pull request's menu offers of the plugins' commands.
type pluginMenu struct{ Deps }

func (pluginMenu) Normalize(a *pageapi.PluginMenuArgs) error {
	_, _, err := normalizeMenuItem(a)
	return err
}

// normalizeMenuItem is the menu that a's thread or pull request has, and its item: the thread's
// id, or the pull request as owner/name#123 (in lower case, as the app's menus name it).
func normalizeMenuItem(a *pageapi.PluginMenuArgs) (pageapi.PluginMenu, string, error) {
	a.Thread, a.Repo = strings.TrimSpace(a.Thread), strings.TrimSpace(a.Repo)
	switch {
	case a.Thread != "" && (a.Repo != "" || a.Number != nil):
		return "", "", pageapi.Errorf(pageapi.Invalid, "give thread, or repo with number, not both")
	case a.Thread != "":
		return pluginsdk.MenuThread, a.Thread, nil
	case a.Repo == "" && a.Number == nil:
		return "", "", pageapi.Errorf(pageapi.Invalid, "give thread, or repo with number")
	case a.Repo == "" || a.Number == nil:
		return "", "", pageapi.Errorf(pageapi.Invalid, "a pull request is repo, owner/name, with number")
	}
	ref, err := command.NormalizePullRequestRef(fmt.Sprintf("%s#%d", a.Repo, *a.Number))
	if err != nil {
		return "", "", pageapi.Errorf(pageapi.Invalid, "%v", err)
	}
	a.Repo = ref[:strings.LastIndexByte(ref, '#')]
	return pluginsdk.MenuPullRequest, ref, nil
}

// menuItem is a's menu and item, of a thread that there is.
func (d Deps) menuItem(a pageapi.PluginMenuArgs) (pageapi.PluginMenu, string, error) {
	menu, item, err := normalizeMenuItem(&a)
	if err != nil {
		return "", "", err
	}
	if menu == pluginsdk.MenuThread {
		if _, ok := d.Threads.Snapshot().Thread(item); !ok {
			return "", "", notFound("thread", item)
		}
	}
	return menu, item, nil
}

func (p pluginMenu) Read(_ context.Context, a pageapi.PluginMenuArgs) (pageapi.PluginMenuList, error) {
	menu, item, err := p.menuItem(a)
	if err != nil {
		return pageapi.PluginMenuList{}, err
	}
	groups := p.Plugins().Store.Menu(menu, item)
	if groups == nil {
		groups = []pageapi.PluginMenuGroup{}
	}
	return pageapi.PluginMenuList{Groups: groups}, nil
}

// Changes are what a menu's commands and their conditions depend on: the plugins (installed,
// turned on or off, started again), what they and a pull request's checks say (AvailabilityChanged),
// and for a thread the thread, its project and checkout, and its branch's pull requests.
func (p pluginMenu) Changes(a pageapi.PluginMenuArgs) []plugin.Change {
	out := []plugin.Change{plugin.On(p.Bus, func(e plugin.Event) bool {
		_, available := e.(plugin.AvailabilityChanged)
		return available || installedChanged("")(e)
	})}
	if a.Thread == "" {
		return out
	}
	return append(out,
		calm(p.onThread(a.Thread)),
		p.projectChange(""),
		plugin.On(p.Bus, func(e project.Event) bool {
			switch e.(type) {
			case project.WorktreeUpdated, project.WorktreeRemoved:
				return true
			}
			return false
		}),
		plugin.On[gh.BranchPullRequestsUpdated](p.Bus, nil),
	)
}

// menuRun is the command and item that a page names to plugin.menu.run.
func (d Deps) menuRun(a *pageapi.PluginMenuRunArgs) (plugin.MenuItem, error) {
	a.Command = strings.TrimSpace(a.Command)
	if !strings.HasPrefix(a.Command, "plugin.") {
		return plugin.MenuItem{}, pageapi.Errorf(pageapi.Invalid, "command is a plugin's, plugin.<plugin>.<command>, as plugin.menu gives it")
	}
	menu, item, err := d.menuItem(a.PluginMenuArgs)
	if err != nil {
		return plugin.MenuItem{}, err
	}
	return plugin.MenuItem{Command: a.Command, Menu: menu, Item: item}, nil
}
