package plugin

import (
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// ArtifactAction reports a write a trusted HTML page may ask for (pluginsdk's page operations).
func ArtifactAction(name string) bool {
	spec, ok := pluginsdk.PageCommand(name)
	return ok && !spec.Plugin && !spec.ReadOnly && !spec.Resource && !spec.Navigation
}

// ArtifactActionArgs applies the plugin SDK's exact schema. A document never
// inherits a target from the active tab. Require the full thread ID so a
// suffix can't resolve to another thread during confirmation.
func ArtifactActionArgs(cmd command.Command, raw string) (map[string]string, error) {
	if !ArtifactAction(cmd.Name) {
		return nil, fmt.Errorf("%w: unavailable artifact action", ErrInvalidArgument)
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
