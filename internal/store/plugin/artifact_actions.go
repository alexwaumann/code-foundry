package plugin

import (
	"fmt"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// ArtifactActionGroup admits only reviewed, non-navigation registry writes.
// A new plugin command is never automatically available to documents.
func ArtifactActionGroup(name string) (string, error) {
	var want string
	switch name {
	case "thread.pin", "thread.rename", "thread.archive":
		want = "threads.manage"
	case "pr.refresh":
		want = "pr.read"
	case "pr.review", "pr.comment", "pr.review.request":
		want = "pr.review"
	case "pr.draft", "pr.ready", "pr.close", "pr.reopen", "pr.checkbox", "pr.merge", "pr.auto-merge", "pr.revert":
		want = "pr.manage"
	}
	spec, ok := pluginsdk.PageCommand(name)
	if want != "" && ok && !spec.ReadOnly && !spec.Resource && !spec.Navigation {
		for _, c := range artifactCapabilities {
			if c.Name == want && slices.Contains(c.Commands, name) {
				return want, nil
			}
		}
	}
	return "", fmt.Errorf("%w: unavailable artifact action", ErrInvalidArgument)
}

// ArtifactActionArgs applies the plugin SDK's exact schema. A document never
// inherits a target from the active tab. Require the full thread ID so a
// suffix can't resolve to another thread during confirmation.
func ArtifactActionArgs(cmd command.Command, raw string) (map[string]string, error) {
	if _, err := ArtifactActionGroup(cmd.Name); err != nil {
		return nil, err
	}
	if cmd.ReadOnly {
		return nil, fmt.Errorf("%w: unavailable artifact action", ErrFailedPrecondition)
	}
	spec, _ := pluginsdk.PageCommand(cmd.Name)
	if spec.Thread {
		spec.Args = append(spec.Args, "id")
	}
	args, err := frontendArgs(raw, cmd, spec)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	if spec.Thread && (!strings.HasPrefix(args["id"], "s-") || len(args["id"]) <= 2 || strings.ContainsAny(args["id"], " ,\t\r\n")) {
		return nil, fmt.Errorf("%w: supply an explicit thread id", ErrInvalidArgument)
	}
	return args, nil
}

// ArtifactActionData returns only the same narrowly typed outcomes as an
// installed frontend. Never expose a CLI message or a whole thread object.
func ArtifactActionData(name string, res command.Result) string {
	if name == "pr.merge" || name == "pr.revert" {
		raw, err := res.EncodeJSON()
		if err == nil {
			projected := actionOutcome(name, []byte(raw))
			if len(projected) > 0 {
				return string(projected)
			}
		}
	}
	return "null"
}
