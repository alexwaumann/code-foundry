package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThreadCommands, threadCommands{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadBuiltinCommands, builtinCommands{d}) })
}

// threadCommands is the slash commands of a thread.
type threadCommands struct{ Deps }

func (threadCommands) Normalize(a *pageapi.ThreadIDArgs) error { return needID(&a.ID) }

func (p threadCommands) Read(ctx context.Context, a pageapi.ThreadIDArgs) (pageapi.SlashCommandList, error) {
	res, err := answer(p.Thread.SlashCommands(ctx, connect.NewRequest(&v1.SlashCommandsRequest{ThreadId: a.ID})))
	return pageapi.SlashCommandList{Commands: slashCommands(res.GetCommands())}, err
}

func (p threadCommands) Changes(a pageapi.ThreadIDArgs) []plugin.Change {
	return []plugin.Change{p.onThreadLog(a.ID, thread.SlashCommandsChanged{}), p.onAnswering(a.ID)}
}

// builtinCommands is Claude Code's own slash commands.
type builtinCommands struct{ Deps }

func (builtinCommands) Normalize(*pageapi.None) error { return nil }

func (p builtinCommands) Read(ctx context.Context, _ pageapi.None) (pageapi.BuiltinCommands, error) {
	res, err := answer(p.Thread.BuiltinSlashCommands(ctx, connect.NewRequest(&v1.BuiltinSlashCommandsRequest{})))
	return pageapi.BuiltinCommands{Commands: slashCommands(res.GetCommands()), Version: res.GetClaudeCodeVersion()}, err
}

func slashCommands(list []*v1.SlashCommand) (out []pageapi.SlashCommand) {
	for _, c := range list {
		out = append(out, pageapi.SlashCommand{
			Name: c.GetName(), Description: c.GetDescription(), ArgumentHint: c.GetArgumentHint(), Aliases: c.GetAliases(), Builtin: c.GetBuiltin(),
		})
	}
	return out
}
