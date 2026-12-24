package pageop

import (
	"context"
	"errors"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.MCPList, threadMCP{d}) })
}

// threadMCP is a thread's MCP servers as Claude last reported them. The app knows nothing of
// how one is set up, so its command, address, headers and environment are nowhere here. Only
// the text of an error can quote them.
type threadMCP struct{ Deps }

func (threadMCP) Normalize(a *pageapi.MCPListArgs) error {
	if a.Thread = strings.TrimSpace(a.Thread); a.Thread == "" {
		return errors.New("name a thread with thread")
	}
	return nil
}

func (p threadMCP) Read(ctx context.Context, a pageapi.MCPListArgs) (out pageapi.ThreadMCPStatus, err error) {
	res, err := answer(p.Thread.McpStatus(ctx, connect.NewRequest(&v1.McpStatusRequest{ThreadId: a.Thread})))
	if err != nil {
		return out, err
	}
	return publicrecord.ThreadMCP(res.GetStatus()), nil
}

func (p threadMCP) Changes(a pageapi.MCPListArgs) []plugin.Change {
	return []plugin.Change{p.onThreadLog(a.Thread, thread.McpChanged{}), p.onAnswering(a.Thread)}
}
