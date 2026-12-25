package publicrecord

import (
	"net/url"
	"regexp"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The reads of a thread that one answer of the thread service makes, each as its read gives it
// and its command prints it with --json: the read and the command make theirs of one answer
// here, so that the command's text and its --json are of the same answer.

// Prompts is thread.search --role user of an answer that was asked for one more than limit, to know
// whether there are more.
func Prompts(prompts []*v1.SentPrompt, limit int, full bool) pageapi.PromptList {
	out := pageapi.PromptList{Items: []pageapi.SentPrompt{}, More: len(prompts) > limit}
	size := 0
	for _, s := range prompts[:min(len(prompts), limit)] {
		sent := pageapi.SentPrompt{ThreadID: s.GetThreadId(), ThreadName: s.GetThreadName(), ItemID: s.GetItemId(), CreatedAt: Time(s.GetSentAt())}
		if full {
			// Whole, as many as fit in one answer: the rest is more.
			if size += len(s.GetText()) + len(s.GetComposerText()); size > MaxFullPrompts && len(out.Items) > 0 {
				out.More = true
				break
			}
			sent.Text, sent.ComposerText = s.GetText(), s.GetComposerText()
			out.Items = append(out.Items, sent)
			continue
		}
		// 200 of them fit in one value.
		sent.Text, sent.Truncated = Cut(s.GetText(), MaxToolText)
		if composer, long := Cut(s.GetComposerText(), MaxToolText); long {
			sent.Truncated = true
		} else if !sent.Truncated {
			sent.ComposerText = composer
		}
		out.Items = append(out.Items, sent)
	}
	return out
}

// MaxFullPrompts is how much text thread.search --role user --full gives in one answer, of
// the 2 MiB that one holds: what is over it comes on asking for older ones.
const MaxFullPrompts = 1 << 20

// Placement is thread.placement: where a new thread would work.
func Placement(res *v1.CheckPlacementResponse) pageapi.PlacementReport {
	out := pageapi.PlacementReport{Branch: res.GetBranch(), BranchNamedAtCreate: res.GetBranchNamedAtCreate()}
	for _, m := range res.GetMembers() {
		out.Projects = append(out.Projects, pageapi.PlacedInProject{
			ProjectID: m.GetProjectId(), ProjectName: m.GetProjectName(), Outcome: Named[pageapi.PlacementOutcome](m.GetOutcome()),
			Path: m.GetPath(), Branch: m.GetBranch(), Message: m.GetMessage(),
		})
	}
	return out
}

// SnoozeChoices is thread.snooze-options: what a thread can be snoozed until.
func SnoozeChoices(res *v1.SnoozeEventsResponse) pageapi.SnoozeChoices {
	out := pageapi.SnoozeChoices{PullRequests: []pageapi.SnoozePullRequest{}, Plugins: []pageapi.SnoozePluginEvent{}, RecentPlugins: []pageapi.WaitTarget{}}
	for _, e := range res.GetPullRequests() {
		out.PullRequests = append(out.PullRequests, pageapi.SnoozePullRequest{Target: pullRequestTarget(e.GetTarget()), Title: e.GetTitle(), Conditions: AllClosed[pageapi.ThreadSubscriptionCondition](e.GetConditions())})
	}
	for _, e := range res.GetPlugins() {
		out.Plugins = append(out.Plugins, pageapi.SnoozePluginEvent{Target: pluginTarget(e.GetTarget()), Title: e.GetTitle(), PluginName: e.GetPluginName(), Args: NameValues(e.GetArgs())})
	}
	for _, id := range res.GetRecentPlugins() {
		out.RecentPlugins = append(out.RecentPlugins, pluginTarget(id))
	}
	return out
}

// AllClosed is Closed for each of a list, without those that T does not have.
func AllClosed[T interface {
	comparable
	pageapi.Enum
}](words []string) []T {
	var none T
	var out []T
	for _, w := range words {
		if v := Closed[T](w); v != none {
			out = append(out, v)
		}
	}
	return out
}

// ThreadMCP is mcp.list: a thread's MCP servers as Claude last reported them, nil for never.
// The app knows nothing of how one is set up, so its command, address, headers and environment
// are nowhere here. Only the text of an error can quote them, and WithoutCredentials takes
// what can be a credential out of it.
func ThreadMCP(st *v1.ThreadMcpStatus) pageapi.ThreadMCPStatus {
	var out pageapi.ThreadMCPStatus
	if st == nil {
		return out
	}
	out.Checked, out.CheckedAt = true, Time(st.GetCheckedAt())
	for _, s := range st.GetServers() {
		server := pageapi.MCPServer{
			Name: s.GetName(), State: Named[pageapi.MCPServerState](s.GetStatus()), ServerName: s.GetServerName(), Version: s.GetVersion(),
			Error: WithoutCredentials(s.GetError()), Scope: s.GetScope(), Source: s.GetSource(), Transport: Closed[pageapi.MCPTransport](s.GetTransport()),
		}
		if server.State == "" { // one that this version of the app does not know
			server.State = "pending"
		}
		for _, t := range s.GetTools() {
			server.Tools = append(server.Tools, pageapi.MCPTool{
				Name: t.GetName(), Description: t.GetDescription(), ReadOnly: t.GetReadOnly(), Destructive: t.GetDestructive(), OpenWorld: t.GetOpenWorld(),
			})
		}
		out.Items = append(out.Items, server)
	}
	return out
}

var (
	// schemeIn is the value of an Authorization header, whatever is in front of it.
	schemeIn = regexp.MustCompile(`(?i)\b(bearer|basic)\s+[^\s"',;]+`)
	// settingIn is a setting whose name says what it is, as in API_KEY=... or "x-api-key": "...".
	settingIn = regexp.MustCompile(`(?i)([\w-]*(?:token|secret|passw|key|credential|cookie)[\w-]*["']?\s*[:=]\s*["']?)[^\s"',;]+`)
)

// WithoutCredentials is text without what can hold a credential: that of its addresses, the
// value of an Authorization header, and that of a setting which is named like a credential.
func WithoutCredentials(text string) string {
	text = CleanAddresses(text, "…")
	text = schemeIn.ReplaceAllString(text, "$1 …")
	return settingIn.ReplaceAllString(text, "$1…")
}

var addressIn = regexp.MustCompile(`[a-zA-Z][a-zA-Z0-9+.-]*://[^\s"'<>]+`)

// CleanAddresses is text whose addresses have no user, query or fragment, any of which can be a
// password or a token. Each address that had one ends with mark. One that cannot be read is
// left out whole.
func CleanAddresses(text, mark string) string {
	return addressIn.ReplaceAllStringFunc(text, func(address string) string {
		u, err := url.Parse(address)
		if err != nil {
			return "…"
		}
		if u.User == nil && u.RawQuery == "" && u.Fragment == "" {
			return address
		}
		u.User, u.RawQuery, u.Fragment = nil, "", ""
		return u.String() + mark
	})
}
