package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadBuiltinCommands, builtinCommands{d}) })
}

// builtinCommands is Claude Code's own slash commands, which the composer offers as / is typed
// before a thread has started. A started thread's own are the composer's, from its watch.
type builtinCommands struct{ Deps }

func (builtinCommands) Normalize(*pageapi.None) error { return nil }

func (p builtinCommands) Read(ctx context.Context, _ pageapi.None) (pageapi.BuiltinCommands, error) {
	res, err := answer(p.Thread.BuiltinSlashCommands(ctx, connect.NewRequest(&v1.BuiltinSlashCommandsRequest{})))
	return pageapi.BuiltinCommands{Items: publicrecord.SlashCommands(res.GetCommands()), Version: res.GetClaudeCodeVersion()}, err
}
