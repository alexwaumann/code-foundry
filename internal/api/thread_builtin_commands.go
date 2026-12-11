package api

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// BuiltinSlashCommands returns Claude Code's own slash commands, for a composer whose
// thread has none of its own yet (internal/store/thread/builtincommands.go).
func (h *Thread) BuiltinSlashCommands(ctx context.Context, _ *connect.Request[v1.BuiltinSlashCommandsRequest]) (*connect.Response[v1.BuiltinSlashCommandsResponse], error) {
	b, err := h.store.BuiltinSlashCommands(ctx)
	if err != nil {
		return nil, threadError(err)
	}
	return connect.NewResponse(&v1.BuiltinSlashCommandsResponse{
		Commands: slashCommandsToProto(b.Commands), ClaudeCodeVersion: b.Version,
	}), nil
}
