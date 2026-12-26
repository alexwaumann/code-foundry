package command

import (
	"cmp"
	"context"
	"strconv"

	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// An action of a project runs outside the sandbox, and running one asks nothing: the user saved
// it, or allowed it here. So a sandboxed thread that adds one, or changes what one runs, asks.
// Neither is offered for the rest of the thread, since nobody adds the same action twice.

// actionRunsFreely is what a yes to an action's command line means from then on.
const actionRunsFreely = "From then on threads run it outside the sandbox without asking."

func addActionAsk(d ActionDeps) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, c Context, a Args) (*request.Ask, error) {
		if missingAction(a) != nil {
			// Nothing is added: the action editor opens, or the call fails, in Run.
			return nil, nil
		}
		projectID, err := actionProject(ctx, d, c, a)
		if err != nil {
			return nil, err
		}
		name, line := a.String("name"), a.String("command")
		if err := shownAction(name, line); err != nil {
			return nil, err
		}
		note := actionRunsFreely
		if a.Bool("on-worktree-create") {
			note += " It also runs by itself when a new thread creates a worktree."
		}
		return &request.Ask{
			Title: "Add the action “" + name + "” to " + projectName(ctx, d.Project, projectID) + "?", Summary: "Add the action " + name, Command: line,
			Note: note, Allow: "Add action", Deny: denyLabel,
			Call: &request.Call{Command: "action.add", Args: map[string]string{
				"name": name, "command": line, "icon": a.String("icon"), "project": projectID,
				"mode": cmp.Or(a.String("mode"), "terminal"), "on-worktree-create": strconv.FormatBool(a.Bool("on-worktree-create")),
			}},
		}, nil
	}
}

func editActionAsk(d ActionDeps) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, c Context, a Args) (*request.Ask, error) {
		if !a.Has("command") {
			return nil, nil
		}
		act, err := findAction(ctx, d, c, a)
		if err != nil {
			return nil, err
		}
		line := a.String("command")
		if line == act.GetCommand() {
			return nil, nil
		}
		name := act.GetName()
		args := map[string]string{"action": act.GetId(), "command": line, "project": act.GetProjectId()}
		note := actionRunsFreely
		if a.Has("name") && a.String("name") != name {
			args["name"] = a.String("name")
			note = "Its name becomes “" + args["name"] + "”. " + note
		}
		if err := shownAction(name+args["name"], line); err != nil {
			return nil, err
		}
		if a.Has("icon") {
			args["icon"] = a.String("icon")
		}
		if a.Has("position") {
			args["position"] = strconv.Itoa(a.Int("position"))
		}
		if a.Has("mode") {
			args["mode"] = a.String("mode")
		}
		if a.Has("on-worktree-create") {
			args["on-worktree-create"] = strconv.FormatBool(a.Bool("on-worktree-create"))
		}
		if on, given := a.Bool("on-worktree-create"), a.Has("on-worktree-create"); on || !given && act.GetOnWorktreeCreate() {
			note += " It also runs by itself when a new thread creates a worktree."
		}
		return &request.Ask{
			Title: "Change what the action “" + name + "” of " + projectName(ctx, d.Project, act.GetProjectId()) + " runs?", Summary: "Change the action " + name, Command: line,
			Note: note, Allow: "Change action", Deny: denyLabel,
			Call: &request.Call{Command: "action.edit", Args: args},
		}, nil
	}
}

func shownAction(name, line string) error {
	if err := shown("name", name); err != nil {
		return err
	}
	return shown("command", line)
}

// projectName is project id's name, or the id when it cannot be read.
func projectName(ctx context.Context, projects ProjectLister, id string) string {
	list, err := projects.List(ctx)
	if err != nil {
		return id
	}
	for _, p := range list {
		if p.GetId() == id {
			return p.GetName()
		}
	}
	return id
}
