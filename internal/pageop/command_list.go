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

// The app's commands (command.list), or what a thread's or a pull request's menu offers of the
// plugins' commands (plugin.Manager.Menu), and running one of those for that thread or pull
// request, as the app's own menus do, so that a page that stands in for one of the app's views
// offers the same.

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.CommandList, commandList{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.ByMenu(pageapi.PluginMenuRun, d.menuRun) })
}

var _ plugin.CallerGuard[pageapi.CommandListArgs, pageapi.Commands] = commandList{}

// commandList is every command, one in full, or what a menu offers of the plugins' commands.
type commandList struct{ Deps }

func (commandList) Normalize(a *pageapi.CommandListArgs) error {
	a.Command = strings.TrimSpace(a.Command)
	if a.Menu == "" {
		if a.Thread != "" || a.Repo != "" || a.Number != nil {
			return pageapi.Errorf(pageapi.Invalid, "thread, repo and number name the item of a menu: give menu too")
		}
		return nil
	}
	if a.Command != "" || a.All {
		return pageapi.Errorf(pageapi.Invalid, "a menu offers the plugins' commands: not with command or all")
	}
	_, err := normalizeMenuItem(a.Menu, &a.Thread, &a.Repo, a.Number)
	return err
}

// normalizeMenuItem is the item of menu that thread, or repo and number, name: the thread's id,
// or the pull request as owner/name#123 (in lower case, as the app's menus name it). It puts the
// repository's own spelling in repo.
func normalizeMenuItem(menu pageapi.PluginMenu, thread, repo *string, number *int32) (string, error) {
	*thread, *repo = strings.TrimSpace(*thread), strings.TrimSpace(*repo)
	switch {
	case menu == pluginsdk.MenuThread && (*repo != "" || number != nil):
		return "", pageapi.Errorf(pageapi.Invalid, "a thread's menu is thread, not repo and number")
	case menu == pluginsdk.MenuThread && *thread == "":
		return "", pageapi.Errorf(pageapi.Invalid, "a thread's menu needs thread")
	case menu == pluginsdk.MenuThread:
		return *thread, nil
	case *thread != "":
		return "", pageapi.Errorf(pageapi.Invalid, "a pull request's menu is repo with number, not thread")
	case *repo == "" || number == nil:
		return "", pageapi.Errorf(pageapi.Invalid, "a pull request's menu needs repo, owner/name, with number")
	}
	ref, err := command.NormalizePullRequestRef(fmt.Sprintf("%s#%d", *repo, *number))
	if err != nil {
		return "", pageapi.Errorf(pageapi.Invalid, "%v", err)
	}
	*repo = ref[:strings.LastIndexByte(ref, '#')]
	return ref, nil
}

// menuItem is the item of menu, of a thread that there is.
func (d Deps) menuItem(menu pageapi.PluginMenu, thread, repo string, number *int32) (string, error) {
	item, err := normalizeMenuItem(menu, &thread, &repo, number)
	if err != nil {
		return "", err
	}
	if menu == pluginsdk.MenuThread {
		if _, ok := d.Threads.Snapshot().Thread(item); !ok {
			return "", notFound("thread", item)
		}
	}
	return item, nil
}

func (c commandList) Read(_ context.Context, a pageapi.CommandListArgs) (pageapi.Commands, error) {
	if a.Menu != "" {
		item, err := c.menuItem(a.Menu, a.Thread, a.Repo, a.Number)
		if err != nil {
			return pageapi.Commands{}, err
		}
		items := []pageapi.Command{}
		for _, x := range c.Plugins().Store.Menu(a.Menu, item) {
			if a.Kind == "" || x.Kind == a.Kind {
				items = append(items, x)
			}
		}
		return pageapi.Commands{Items: items}, nil
	}
	items, err := c.Commands.Catalog(command.CatalogQuery{Name: a.Command, Kind: a.Kind, All: a.All})
	return pageapi.Commands{Items: items}, err
}

// Keep gives a page and a plugin only what they may call: what is internal is the app's, the
// user's or Ember's alone.
func (c commandList) Keep(by command.Asker, a pageapi.CommandListArgs) (func(pageapi.Commands) pageapi.Commands, error) {
	if !by.Outside {
		return nil, nil
	}
	if x, ok := c.Commands.Get(a.Command); ok && x.Internal != command.Public {
		return nil, pageapi.Errorf(pageapi.Invalid, "there is no command %q that a page or a plugin may call", a.Command)
	}
	return func(l pageapi.Commands) pageapi.Commands {
		kept := make([]pageapi.Command, 0, len(l.Items))
		for _, c := range l.Items {
			if c.Internal == "" {
				kept = append(kept, c)
			}
		}
		l.Items = kept
		return l
	}, nil
}

// Changes are what the commands depend on: the plugins' (installed, turned on or off, started
// again). A menu's also depend on what the plugins and a pull request's checks say
// (AvailabilityChanged), and a thread's on the thread, its project and checkout, and its
// branch's pull requests.
func (c commandList) Changes(a pageapi.CommandListArgs) []plugin.Change {
	if a.Menu == "" {
		return []plugin.Change{plugin.Paced(schemaPace, plugin.On(c.Bus, installedChanged("")))}
	}
	out := []plugin.Change{plugin.On(c.Bus, func(e plugin.Event) bool {
		_, available := e.(plugin.AvailabilityChanged)
		return available || installedChanged("")(e)
	})}
	if a.Thread == "" {
		return out
	}
	return append(out,
		calm(c.onThread(a.Thread)),
		c.projectChange(""),
		plugin.On(c.Bus, func(e project.Event) bool {
			switch e.(type) {
			case project.WorktreeUpdated, project.WorktreeRemoved:
				return true
			}
			return false
		}),
		plugin.On[gh.BranchPullRequestsUpdated](c.Bus, nil),
	)
}

// menuRun is the command and item that a page names to plugin.menu.run.
func (d Deps) menuRun(a *pageapi.PluginMenuRunArgs) (plugin.MenuItem, error) {
	a.Command = strings.TrimSpace(a.Command)
	if !strings.HasPrefix(a.Command, "plugin.") {
		return plugin.MenuItem{}, pageapi.Errorf(pageapi.Invalid, "command is a plugin's, plugin.<plugin>.<command>, as command.list gives it")
	}
	menu := pageapi.PluginMenu(pluginsdk.MenuPR)
	switch {
	case strings.TrimSpace(a.Thread) != "" && (strings.TrimSpace(a.Repo) != "" || a.Number != nil):
		return plugin.MenuItem{}, pageapi.Errorf(pageapi.Invalid, "give thread, or repo with number, not both")
	case strings.TrimSpace(a.Thread) != "":
		menu = pluginsdk.MenuThread
	case strings.TrimSpace(a.Repo) == "" && a.Number == nil:
		return plugin.MenuItem{}, pageapi.Errorf(pageapi.Invalid, "give thread, or repo with number")
	}
	item, err := d.menuItem(menu, a.Thread, a.Repo, a.Number)
	if err != nil {
		return plugin.MenuItem{}, err
	}
	return plugin.MenuItem{Command: a.Command, Menu: menu, Item: item}, nil
}
