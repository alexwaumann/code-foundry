package api

import (
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// userRequests is a queue with these requests.
type userRequests []request.Request

func (u *userRequests) List(id string) []request.Request {
	return slices.DeleteFunc(slices.Clone(*u), func(r request.Request) bool { return id != "" && r.Thread != id })
}

func (u *userRequests) ReadsFreely(string, terminal.Terminal) bool { return false }

// readItems has an item of every kind, with a value for everything that the app knows of one.
func readItems() []thread.Item {
	at := func(id string, kind thread.ItemKind, change func(*thread.Item)) thread.Item {
		it := thread.Item{ID: id, Kind: kind, CreatedAt: readAt, UpdatedAt: readAt.Add(time.Second)}
		change(&it)
		return it
	}
	cost := 0.25
	plan, _ := theme.ParseFile([]byte(`{"id":"my-dark","name":"My dark","scheme":"dark","base":{"background":"#101010","foreground":"#f0f0f0","accent":"#3399ff"}}`))
	return []thread.Item{
		at("created", thread.KindNote, func(it *thread.Item) { it.Text, it.NoteCreatedBy = "Created by Lead", "s-00000000b002" }),
		at("sent", thread.KindNote, func(it *thread.Item) {
			it.Text = "Asked Worker"
			it.Sent = &thread.SentMessage{ToThreadID: "s-00000000d004", ToName: "Worker", Relation: thread.RelationWorker, Reply: thread.ReplyWanted, ItemID: "there", Ordinal: 4,
				RepliedAt: readAt, ReplyItemID: "reply", Unanswered: thread.UnansweredArchived}
		}),
		at("prompt", thread.KindUserMessage, func(it *thread.Item) {
			it.Text, it.ComposerText, it.Attachments = "Fix <it> & \"go\" \U0001F63A", "Fix @file", []string{"/attachments/1-a.png"}
			it.SentBy, it.SenderRelation, it.Reply, it.ReadAt = "s-00000000b002", thread.RelationLead, thread.ReplyNone, readAt
			it.ResumeNote, it.SeedPrefix = "You were interrupted", "What was said before"
		}),
		at("wake", thread.KindUserMessage, func(it *thread.Item) {
			it.Text, it.Origin, it.WakeTitle, it.WakeJSON, it.Queued = "Woken", thread.OriginWake, "#7 is merged", `{"kind":"pull_request"}`, true
		}),
		at("thought", thread.KindThinking, func(it *thread.Item) { it.Text = "Hm" }),
		at("toolu_1", thread.KindToolCall, func(it *thread.Item) {
			it.Tool = &thread.ToolCall{ToolUseID: "toolu_1", Name: "Read", InputJSON: `{"file_path":"/w/a"}`, Status: thread.ToolError, Output: "no such file", IsError: true, ResultJSON: `{"a":1}`}
		}),
		at("sub", thread.KindAssistantText, func(it *thread.Item) { it.Text, it.ParentToolUseID = "I looked", "toolu_2" }),
		at("perm-1", thread.KindPermission, func(it *thread.Item) {
			it.Request = &thread.Request{RequestID: "1", ToolName: "Bash", DisplayName: "Terminal", Title: "Run it", Description: "Runs the tests", ToolUseID: "toolu_4", AgentID: "a1",
				BlockedPath: "/etc", DecisionReason: "outside", InputJSON: `{"command":"make test"}`, SuggestionsJSON: `[{}]`, State: thread.RequestPending}
		}),
		at("plan-2", thread.KindPermission, func(it *thread.Item) {
			it.CreatedAt = readAt.Add(-time.Minute)
			it.Request = &thread.Request{RequestID: "2", ToolName: "ExitPlanMode", InputJSON: `{"plan":"# First\nthis"}`, State: thread.RequestPending}
		}),
		at("q-3", thread.KindQuestion, func(it *thread.Item) {
			it.Request = &thread.Request{RequestID: "3", ToolName: "AskUserQuestion", State: thread.RequestPending,
				InputJSON: `{"questions":[{"question":"Which one?","header":"One","multiSelect":true,"options":[{"label":"A","description":"the first"},{"label":"B"}]}]}`,
				PassedUp:  &thread.PassedUp{From: "s-00000000d004", FromName: "Worker", Kind: thread.PassUpAsk, Assuming: "A", Auto: true}}
		}),
		at("q-4", thread.KindQuestion, func(it *thread.Item) {
			it.Request = &thread.Request{RequestID: "4", ToolName: "AskUserQuestion", State: thread.RequestAllowed, Decision: thread.DecisionAllow, Message: "said",
				InputJSON: `{"questions":[{"question":"b?","options":[]},{"question":"a?","options":[]}]}`, Answers: map[string]string{"b?": "2", "a?": "1"}}
		}),
		at("html-1", thread.KindHTML, func(it *thread.Item) {
			it.HTML = &thread.HTMLPage{Path: "out.html", BaseDir: "/w/one", Title: "Out", Description: "a page", Icon: "chart", Thumbnail: "aGk="}
		}),
		at("images-1", thread.KindHTML, func(it *thread.Item) {
			it.HTML = &thread.HTMLPage{Artifact: "a-1", ArtifactKind: artifact.Images, Path: "a.png", Files: []string{"/w/one/a.png", "/w/one/b.png"}, BaseDir: "/w/one", Title: "Shots"}
		}),
		at("visual-1", thread.KindHTML, func(it *thread.Item) {
			it.HTML = &thread.HTMLPage{BaseDir: "/w/one", Title: "Drawn", Markup: "<p>"}
		}),
		at("theme-1", thread.KindTheme, func(it *thread.Item) {
			it.Theme = &thread.ThemeCard{File: plan, Applied: true, Previous: "my-dark", PreviousVersion: "v1", PreviousGone: true}
		}),
		at("compacted", thread.KindCompaction, func(it *thread.Item) {
			it.Text, it.Compaction = "the summary", &thread.Compaction{Trigger: "auto", PreTokens: 9000, PostTokens: 100}
		}),
		at("printed", thread.KindCommandOutput, func(it *thread.Item) { it.Text = "printed" }),
		at("failed", thread.KindError, func(it *thread.Item) { it.Text = "it exited" }),
		at("text", thread.KindAssistantText, func(it *thread.Item) { it.Text, it.APIError = "Overloaded", true }),
		at("turn-1", thread.KindTurnEnd, func(it *thread.Item) {
			it.Turn = &thread.TurnEnd{Subtype: "error_during_execution", IsError: true, Interrupted: true, StopReason: "end_turn", TerminalReason: "aborted", DurationMS: 1200, NumTurns: 3,
				CostUSD: 1.5, TurnCostUSD: &cost, Model: "claude-opus-5-5", InputTokens: 1, OutputTokens: 2, CacheReadTokens: 3, CacheWriteTokens: 4, Errors: []string{"stopped"}}
		}),
		at("long", thread.KindToolCall, func(it *thread.Item) {
			it.Tool = &thread.ToolCall{ToolUseID: "toolu_5", Name: "Bash", InputJSON: `{"command":"ls"}`, Status: thread.ToolDone, Output: strings.Repeat("a", 4095) + "é and more"}
		}),
		at("writing", thread.KindAssistantText, func(it *thread.Item) { it.Text, it.Streaming = "I am", true }),
		at("app-1", thread.KindPermission, func(it *thread.Item) {
			it.Request = &thread.Request{RequestID: "rq-0000000001", ToolName: "code-foundry", DisplayName: "Code Foundry", Title: "Run it?", Description: "to build",
				InputJSON: `{"command":"brew install <it>"}`, State: thread.RequestPending,
				App: &thread.AppRequest{Action: "terminal.new", Summary: "Run brew install <it>", Note: "Runs in ~/one.", Allow: "Run once", Deny: "Deny", Danger: true, InThread: true}}
		}),
	}
}

// threadReads are the reads about threads.
func threadReads() []pageReadCase {
	lead := thread.Thread{ID: "s-00000000b002", Name: "Lead", State: thread.StateDisconnected, Status: thread.StatusIdle, CreatedAt: readAt.Add(-time.Hour),
		Usage: []thread.UsageBucket{{Model: "claude-opus-5-5", Day: "2026-12-13", Requests: 1, Output: 5}}}
	threads := func(p *operationPages) {
		p.threads.Put(readThread())
		p.threads.Put(lead)
	}
	with := func(more func(*operationPages)) func(*operationPages) {
		return func(p *operationPages) { threads(p); more(p) }
	}
	items := with(func(p *operationPages) { p.threads.PutItems(tabThread, readItems()...) })
	const id = `"id":"` + tabThread + `"`
	commands := []thread.SlashCommand{{Name: "compact", Description: "Make <it> short", ArgumentHint: "[what]", Aliases: []string{"c"}, Builtin: true}, {Name: "deploy"}}
	mcp := func(servers ...thread.McpServer) func(*operationPages) {
		return with(func(p *operationPages) {
			p.threads.PutMcp(tabThread, &thread.McpStatus{CheckedAt: readAt, Servers: servers})
		})
	}
	return []pageReadCase{
		{op: "thread.list", name: "full", args: `{"ids":["` + lead.ID + `","` + tabThread + `"]}`, watch: true, set: threads},
		{op: "thread.list", name: "none", args: `{"status":"busy"}`, watch: true, set: threads},
		{op: "thread.list", name: "tree", args: `{"descendantsOf":"` + lead.ID + `","archived":"include","plugin":"*","resident":"include"}`, watch: true, set: threads},
		{op: "thread.get", name: "full", args: `{` + id + `}`, plugin: `{}`, inThread: true, set: threads},
		{op: "thread.pending", name: "all", args: `{}`, watch: true, set: items},
		{op: "thread.pending", name: "none", args: `{"id":"` + lead.ID + `"}`, watch: true, set: items},
		{op: "thread.transcript", name: "full", args: `{` + id + `}`, watch: true, set: items},
		{op: "thread.transcript", name: "before", args: `{` + id + `,"before":"thought","limit":2,"kinds":["user-message","note"]}`, watch: true, set: items},
		{op: "thread.transcript", name: "agent", args: `{` + id + `,"agent":"a1"}`, watch: true, set: items},
		{op: "thread.item", name: "tool", args: `{` + id + `,"item":"toolu_1"}`, set: items},
		{op: "thread.item", name: "artifact", args: `{` + id + `,"item":"html-1"}`, set: items},
		{op: "thread.item", name: "visual", args: `{` + id + `,"item":"visual-1"}`, set: items},
		{op: "thread.attachment", name: "whole", args: `{"path":"/attachments/1-a.png"}`},
		{op: "thread.agents", name: "full", args: `{` + id + `}`, watch: true, set: threads},
		{op: "thread.usage", name: "thread", args: `{` + id + `}`, watch: true, set: threads},
		{op: "thread.usage", name: "agent", args: `{` + id + `,"agent":"a1"}`, watch: true, set: threads},
		{op: "thread.usage", name: "all", args: `{"since":"2026-12-13"}`, watch: true, set: with(func(p *operationPages) {
			p.threads.SetRetiredUsage([]thread.UsageBucket{{Model: "claude-opus-5-5", Day: "2026-12-12", Output: 1}, {Model: "claude-opus-5-5", Day: "2026-12-13", Output: 7}, {Model: "claude-opus-5-5", Day: thread.UnknownDay, Output: 9}})
		})},
		{op: "thread.subscriptions", name: "full", args: `{` + id + `}`, watch: true, set: with(func(p *operationPages) {
			p.threads.PutSubscription(thread.Subscription{ID: "sub-1", SubscriberID: tabThread, TargetKind: thread.TargetPlugin, TargetID: "ci/deploy", Condition: thread.CondFired, Args: map[string]string{"env": "prod"},
				Repeat: true, Note: "then <ship>", CreatedAt: readAt, FiredCount: 2, LastFiredAt: readAt})
			p.threads.PutSubscription(thread.Subscription{ID: "sub-2", SubscriberID: lead.ID, TargetKind: thread.TargetThread, TargetID: tabThread, Condition: thread.CondSettled})
		})},
		{op: "thread.snooze.events", name: "full", args: `{` + id + `}`, set: with(func(p *operationPages) {
			p.threads.Events = thread.SnoozeEvents{RecentPlugins: []string{"ci/deploy"},
				PullRequests: []thread.SnoozePullRequest{{Target: "o/r#7", Number: 7, Title: "Fix <it>", Conditions: []thread.Condition{thread.CondMerged}}},
				Plugins:      []thread.PluginSource{{Target: "ci/deploy", Title: "Deploy", PluginName: "CI", Args: map[string]string{"env": "prod"}}}}
		})},
		{op: "thread.commands", name: "full", args: `{` + id + `}`, watch: true, set: with(func(p *operationPages) { p.threads.PutSlashCommands(tabThread, commands) })},
		{op: "thread.commands.builtin", name: "full", args: `{}`, set: func(p *operationPages) {
			p.threads.PutBuiltinSlashCommands(thread.BuiltinCommands{Commands: commands[:1], Version: "2.1.0"})
		}},
		{op: "mcp.list", name: "full", args: `{"thread":"` + tabThread + `"}`, watch: true, set: mcp(
			thread.McpServer{Name: "docs", Status: thread.McpConnected, ServerName: "Docs", Version: "1", Scope: "user", Source: "plugin", Transport: "http",
				Tools: []thread.McpTool{{Name: "find", Description: "Finds <it>", ReadOnly: true, Destructive: true, OpenWorld: true}}},
			thread.McpServer{Name: "broken", Status: thread.McpFailed, Error: "GET https://me:pw@mcp.example.com/sse?key=abc: 401"},
		)},
		{op: "mcp.list", name: "unchecked", args: `{"thread":"` + lead.ID + `"}`, watch: true, set: threads},
		{op: "thread.prompts", name: "full", args: `{` + id + `}`, set: with(func(p *operationPages) {
			p.threads.SetPrompts(
				thread.SentPrompt{ThreadID: tabThread, ThreadName: "Fix", ItemID: "prompt", Text: "Fix <it>", ComposerText: "Fix @it", SentAt: readAt},
				thread.SentPrompt{ThreadID: tabThread, ItemID: "long", Text: strings.Repeat("a", 4097), ComposerText: "a", SentAt: readAt})
		})},
		{op: "thread.search", name: "full", args: `{"query":"fix"}`, set: func(p *operationPages) {
			t := thread.Thread{ID: tabThread, Name: "Fix it", ArchivedAt: readAt, LastActivityAt: readAt}
			p.threads.SetSearch(thread.SearchResult{CaseSensitive: true, NamesOnly: true, Truncated: true, TotalHits: 9, TotalThreads: 4, TotalNames: 3,
				Threads: []thread.ThreadNameMatch{{Thread: t, Ranges: []thread.MatchRange{{Start: 0, End: 3}}}},
				Groups: []thread.SearchGroup{{Thread: t, TotalHits: 2, Hits: []thread.SearchHit{
					{ThreadID: tabThread, ItemID: "prompt", Ordinal: 3, Speaker: thread.SpeakerUser, CreatedAt: readAt, Snippet: "\U0001F63A fix", Ranges: []thread.MatchRange{{Start: 2, End: 5}}, ParentToolUseID: "toolu_2"},
				}}}})
		}},
		{op: "worktree.list", name: "thread", args: `{"thread":"` + tabThread + `"}`, watch: true, set: with(func(p *operationPages) {
			p.git.Set("p-1", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{{Path: "/w/one", State: project.GitCurrent, Branch: "Feature/One", Head: readHead, Modified: 2}}})
		})},
		{op: "thread.placement", name: "full", args: `{"projects":["p-1"],"branch":"topic"}`, set: func(p *operationPages) {
			p.threads.SetPlacement(thread.PlacementReport{Branch: "topic", BranchNamedAtCreate: true, Members: []thread.MemberPlacement{
				{ProjectID: "p-1", ProjectName: "One", Outcome: thread.PlacementRefused, Path: "/w/one", Branch: "topic", Message: "it is <in use>"},
			}})
		}},
		{op: "request.list", name: "full", args: `{"thread":"` + tabThread + `"}`, watch: true, set: with(func(p *operationPages) {
			p.requests = userRequests{
				{ID: "rq-0000000001", State: request.Pending, CreatedAt: readAt, Ask: request.Ask{Thread: tabThread, Action: "terminal.new", Title: "Run it?", Summary: "Run <it>",
					Command: "<it>", Reason: "to build", Note: "Runs in ~/one.", Allow: "Run once", Deny: "Deny", InThread: true, Run: &request.Run{Argv: []string{"secret-free"}, Cwd: "/one"}}},
				{ID: "rq-0000000002", State: request.Running, CreatedAt: readAt, TerminalID: "t-1", Ask: request.Ask{Thread: tabThread, Action: "action.add", Title: "Add it?", Summary: "Add it",
					Call: &request.Call{Command: "action.add"}}},
			}
		})},
		{op: "request.list", name: "none", args: `{}`},
		{op: "thread.removed", name: "full", args: `{}`, watch: true, set: with(func(p *operationPages) {
			p.threads.Now = func() time.Time { return readAt }
			_ = p.threads.Remove(p.t.Context(), tabThread)
		})},
	}
}
