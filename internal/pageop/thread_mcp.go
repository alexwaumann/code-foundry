package pageop

import (
	"context"
	"net/url"
	"regexp"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThreadMCP, threadMCP{d}) })
}

// threadMCP is a thread's MCP servers as Claude last reported them. The app knows nothing of
// how one is set up, so its command, address, headers and environment are nowhere here. Only
// the text of an error can quote them.
type threadMCP struct{ Deps }

func (threadMCP) Normalize(a *pageapi.ThreadIDArgs) error { return needID(&a.ID) }

func (p threadMCP) Read(ctx context.Context, a pageapi.ThreadIDArgs) (out pageapi.ThreadMCPStatus, err error) {
	res, err := answer(p.Thread.McpStatus(ctx, connect.NewRequest(&v1.McpStatusRequest{ThreadId: a.ID})))
	if err != nil || res.GetStatus() == nil {
		return out, err
	}
	out.Checked, out.CheckedAt = true, timeOf(res.GetStatus().GetCheckedAt())
	for _, s := range res.GetStatus().GetServers() {
		server := pageapi.MCPServer{
			Name: s.GetName(), Status: named[pageapi.MCPServerStatus](s.GetStatus()), ServerName: s.GetServerName(), Version: s.GetVersion(),
			Error: withoutCredentials(s.GetError()), Scope: s.GetScope(), Source: s.GetSource(), Transport: s.GetTransport(),
		}
		if server.Status == "" { // one that this version of the app does not know
			server.Status = pageapi.MCPServerStatus(v1.McpServerStatus_MCP_SERVER_STATUS_PENDING.String())
		}
		for _, t := range s.GetTools() {
			server.Tools = append(server.Tools, pageapi.MCPTool{
				Name: t.GetName(), Description: t.GetDescription(), ReadOnly: t.GetReadOnly(), Destructive: t.GetDestructive(), OpenWorld: t.GetOpenWorld(),
			})
		}
		out.Servers = append(out.Servers, server)
	}
	return out, nil
}

func (p threadMCP) Changes(a pageapi.ThreadIDArgs) []plugin.Change {
	return []plugin.Change{p.onThreadLog(a.ID, thread.McpChanged{})}
}

var (
	addressIn = regexp.MustCompile(`[a-zA-Z][a-zA-Z0-9+.-]*://[^\s"'<>]+`)
	// schemeIn is the value of an Authorization header, whatever is in front of it.
	schemeIn = regexp.MustCompile(`(?i)\b(bearer|basic)\s+[^\s"',;]+`)
	// settingIn is a setting whose name says what it is, as in API_KEY=... or "x-api-key": "...".
	settingIn = regexp.MustCompile(`(?i)([\w-]*(?:token|secret|passw|key|credential|cookie)[\w-]*["']?\s*[:=]\s*["']?)[^\s"',;]+`)
)

// withoutCredentials is text without what can hold a credential: the user, the query and the
// end of an address, the value of an Authorization header, and that of a setting which is
// named like a credential.
func withoutCredentials(text string) string {
	text = addressIn.ReplaceAllStringFunc(text, func(address string) string {
		u, err := url.Parse(address)
		if err != nil {
			return "…"
		}
		if u.User == nil && u.RawQuery == "" && u.Fragment == "" {
			return address
		}
		u.User, u.RawQuery, u.Fragment = nil, "", ""
		return u.String() + "…"
	})
	text = schemeIn.ReplaceAllString(text, "$1 …")
	return settingIn.ReplaceAllString(text, "$1…")
}
