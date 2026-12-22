package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// plugin.menu: the plugins' commands that a thread's menu or a pull request's menu offers for
// that thread or pull request (a manifest command's menus), with their when clauses evaluated
// for it and not for what the caller has open. The app's menus list them under Plugins ▸.

// RegisterPluginMenu registers plugin.menu. It prints the read of its name (plugin.Manager.Menu).
func RegisterPluginMenu(r *Registry) error {
	return r.Register(Command{
		Name:      "plugin.menu",
		NoPalette: true,
		ReadOnly:  true,
		Title:     "List Plugin Menu Commands",
		Description: "List the plugin commands that the menu of a thread (--thread) or of a pull request (--repo, --number) offers, " +
			"by plugin: those whose plugin lists that menu and whose condition holds for that thread or pull request. " +
			"One whose condition waits on the pull request's checks is listed as not available yet. Run one with the item in its arg. " +
			"As the read plugin.menu.",
		Category:     "Plugin",
		NoKeybinding: true,
		JSON:         reflect.TypeFor[pageapi.PluginMenuList](),
		Args: []ArgSpec{
			{Name: "thread", Type: String, ID: ThreadID, Description: "The thread whose menu it is" + IDHelp},
			{Name: "repo", Type: String, Description: "The repository (owner/name) of the pull request whose menu it is, with --number"},
			{Name: "number", Type: Int, Description: "The number of that pull request"},
		},
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			menu, item, err := pluginMenuItem(a)
			if err != nil {
				return Result{}, err
			}
			more := map[string]any{"thread": item}
			if menu != pluginsdk.MenuThread {
				i := strings.LastIndexByte(item, '#')
				more = map[string]any{"repo": item[:i], "number": a.Int("number")}
			}
			list, err := readOnce[pageapi.PluginMenuList](ctx, r, c, "plugin.menu", a, more)
			if err != nil {
				return Result{}, err
			}
			return Result{Message: formatPluginMenu(list.Items), JSON: list}, nil
		},
	})
}

// pluginMenuItem is the menu that plugin.menu's args name, and its item: a thread's id, or a
// pull request as owner/name#123.
func pluginMenuItem(a Args) (pageapi.PluginMenu, string, error) {
	thread, repo := strings.TrimSpace(a.String("thread")), strings.TrimSpace(a.String("repo"))
	switch {
	case thread != "" && (repo != "" || a.Has("number")):
		return "", "", InvalidArg("thread", "give --thread, or --repo with --number, not both")
	case thread != "":
		return "thread", thread, nil
	case repo == "" && !a.Has("number"):
		return "", "", InvalidArg("thread", "give --thread, or --repo with --number")
	case repo == "" || a.Int("number") < 1:
		return "", "", InvalidArg("number", "a pull request is --repo owner/name with --number, a positive number")
	}
	ref, err := NormalizePullRequestRef(fmt.Sprintf("%s#%d", repo, a.Int("number")))
	if err != nil {
		return "", "", InvalidArg("repo", "%v", err)
	}
	return pluginsdk.MenuPR, ref, nil
}

// formatPluginMenu is plugin.menu's text: each plugin's name, then its commands.
func formatPluginMenu(groups []pageapi.PluginMenuGroup) string {
	if len(groups) == 0 {
		return "no plugin command is offered here"
	}
	var sb strings.Builder
	for i, g := range groups {
		if i > 0 {
			sb.WriteString("\n")
		}
		sb.WriteString(g.DisplayName + "\n")
		for _, c := range g.Commands {
			title := c.Title
			if c.Confirm {
				title += "…"
			}
			fmt.Fprintf(&sb, "  %s  %s (--%s)", c.Name, title, c.Arg)
			if !c.Available {
				sb.WriteString(": not available yet, " + c.Reason)
			}
			sb.WriteString("\n")
		}
	}
	return strings.TrimRight(sb.String(), "\n")
}
