package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// plugin.menu: the plugins' commands that a thread's menu or a pull request's menu offers for
// that thread or pull request (a manifest command's menus), with their when clauses evaluated
// for it and not for what the caller has open. The app's menus list them under Plugins ▸.

// PluginMenuSource answers plugin.menu (the plugin store, plugin.Manager.Menu): menu is the
// menu, item its thread's id or its pull request as owner/name#123.
type PluginMenuSource interface {
	Menu(menu pageapi.PluginMenu, item string) []pageapi.PluginMenuGroup
}

var errNoPluginMenu = connect.NewError(connect.CodeUnimplemented, errors.New("plugin menu is not available"))

// RegisterPluginMenu registers plugin.menu. A nil s registers it failing with Unimplemented.
func RegisterPluginMenu(r *Registry, s PluginMenuSource) error {
	return r.Register(Command{
		Name:      "plugin.menu",
		NoPalette: true,
		ReadOnly:  true,
		Title:     "List Plugin Menu Commands",
		Description: "List the plugin commands that the menu of a thread (--thread) or of a pull request (--repo, --number) offers, " +
			"by plugin: those whose plugin lists that menu and whose condition holds for that thread or pull request. " +
			"One whose condition waits on the pull request's checks is listed as not available yet. Run one with the item in its arg.",
		Category:     "Plugin",
		NoKeybinding: true,
		JSON:         reflect.TypeFor[[]pageapi.PluginMenuGroup](),
		Args: []ArgSpec{
			{Name: "thread", Type: String, ID: ThreadID, Description: "The thread whose menu it is" + IDHelp},
			{Name: "repo", Type: String, Description: "The repository (owner/name) of the pull request whose menu it is, with --number"},
			{Name: "number", Type: Int, Description: "The number of that pull request"},
		},
		Run: func(_ context.Context, _ Context, a Args) (Result, error) {
			if s == nil {
				return Result{}, errNoPluginMenu
			}
			menu, item, err := pluginMenuItem(a)
			if err != nil {
				return Result{}, err
			}
			groups := s.Menu(menu, item)
			if groups == nil {
				groups = []pageapi.PluginMenuGroup{}
			}
			return Result{Message: formatPluginMenu(groups), JSON: groups}, nil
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
	return "pull-request", ref, nil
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
