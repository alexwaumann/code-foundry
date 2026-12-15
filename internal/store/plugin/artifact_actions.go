package plugin

import (
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ArtifactAction reports a write a trusted HTML page may ask for (pageapi's operations).
func ArtifactAction(name string) bool {
	op, ok := pageapi.Lookup(name)
	return ok && op.Kind == pageapi.Action && op.Needs != pageapi.InstalledPlugin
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
	op, _ := pageapi.Lookup(cmd.Name)
	args, err := frontendArgs(raw, cmd, op.OutsideArgs())
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	if op.Needs == pageapi.LinkedThread && (!strings.HasPrefix(args["id"], "s-") || len(args["id"]) <= 2 || strings.ContainsAny(args["id"], " ,\t\r\n")) {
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
