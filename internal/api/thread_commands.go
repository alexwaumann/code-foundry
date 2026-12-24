package api

import (
	"context"
	"slices"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// A running thread's slash commands.

// SlashCommands returns the slash commands the thread offers; none when not running.
func (h *Thread) SlashCommands(ctx context.Context, threadID string) ([]*v1.SlashCommand, error) {
	cs, err := h.store.SlashCommands(ctx, threadID)
	if err != nil {
		return nil, threadError(err)
	}
	return slashCommandsToProto(cs), nil
}

func slashCommandsToProto(cs []thread.SlashCommand) []*v1.SlashCommand {
	if len(cs) == 0 {
		return nil
	}
	out := make([]*v1.SlashCommand, len(cs))
	for i, c := range cs {
		out[i] = &v1.SlashCommand{
			Name: c.Name, Description: c.Description, ArgumentHint: c.ArgumentHint,
			Aliases: slices.Clone(c.Aliases), Builtin: c.Builtin,
		}
	}
	return out
}
