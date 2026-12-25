package api

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

var updateReads = flag.Bool("update-page-reads", false, "rewrite the results in internal/pageop/testdata")

// pageReadCase is one read whose result is written down in internal/pageop/testdata, as
// <operation>/<name>.json, or .plugin.json and .trusted.json where the two kinds of page
// differ.
type pageReadCase struct {
	op, name string
	// args are both pages' arguments; plugin, if it is not "", a plugin's own.
	args, plugin string
	inThread     bool     // the plugin's page is a thread's tab
	fields       []string // the selection, which decides what pr.get reads
	watch        bool     // the first value of a watch is the same
	set          func(*operationPages)
}

var readAt = time.Date(2026, 12, 14, 9, 30, 15, 120_000_000, time.UTC)

const (
	readHead  = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	readBase  = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	readPhoto = "https://github.com/user-attachments/assets/photo"
	pngBytes  = "\x89PNG\r\n\x1a\n"
)

func readDetail() gh.FullPullRequest {
	d := detailFixture(readAt)
	d.PullRequest.HeadSHA, d.PullRequest.BaseSHA = readHead, readBase
	d.PullRequest.HeadRepoSlug, d.PullRequest.HeadRef = "fork/repo", "Feature/One"
	d.Body = "Fix \"quotes\" & <tags> \\ é \U0001F63A\n\n![photo](" + readPhoto + ")"
	return d
}

// readThread has a value for everything a page might want of a thread.
func readThread() thread.Thread {
	return thread.Thread{
		ID: tabThread, ClaudeSessionID: "claude-session", ProjectID: "p-1", ProjectIDs: []string{"p-1", "p-2"}, WorktreePath: "/w/one",
		CheckoutPaths: map[string]string{"p-1": "/w/one", "p-2": "/w/two"}, Name: "Fix <b> & \"quotes\"", AutoNamed: true, Model: "claude-opus-5-5[1m]", Effort: "high",
		State: thread.StateConnected, Status: thread.StatusNeedsAttention, StatusReason: "permission: Bash", StatusChangedAt: readAt.Add(time.Second),
		CreatedAt: readAt, LastActivityAt: readAt.Add(1500 * time.Microsecond), PermissionMode: thread.PermissionMode(2), BaseRef: "main", CreatedWorktree: true,
		Branch: "Feature/One", WorkspaceID: "w-1", Pinned: true, ArchivedAt: readAt.Truncate(time.Second),
		SnoozedUntil: readAt.Add(time.Hour), SavedAt: readAt.Add(time.Minute),
		LinkedPullRequests: []thread.LinkedPullRequest{{Slug: "o/r", Number: 7, URL: "https://github.com/o/r/pull/7", LinkedAt: readAt, Role: thread.LinkReview, ReviewHeadSHA: readHead, ReviewedAt: readAt}},
		Usage: []thread.UsageBucket{
			{Model: "claude-opus-5-5", Day: "2026-12-13", Requests: 2, Input: 10, Output: 12_345, CacheRead: 1000, CacheWrite5m: 5, CacheWrite1h: 7},
			{Model: "somebody-elses", Day: "2026-12-14", Output: 1},
		},
		CreatedBy: "s-00000000b002", CreatedByName: "Lead", Brief: "a brief with the prompt", Labels: []string{"api", "ui"},
		Report:    thread.Report{Status: thread.ReportBlocked, Summary: "a summary", Data: `{"a":1}`, At: readAt},
		BudgetUSD: 5, BusyTool: "Bash ls", BackgroundShellsRunning: 1, ContextTokens: 1000, LastError: "an error",
		NameProvisional: true, Naming: true, EffortPending: true, BusyUnderPassUp: true, TurnStartedAt: readAt.Add(time.Minute), PendingWorktreePath: "/w/three",
		Retry:       &thread.APIRetry{Attempt: 1, MaxRetries: 10, RetryAt: readAt, Status: 529, Error: "overloaded"},
		PendingMove: &thread.MoveTarget{ProjectID: "p-2", WorkspaceID: "w-1", Path: "/w/moved", Branch: "topic"},
		Setup: &thread.Setup{Phase: thread.SetupDone, StartedAt: readAt, EndedAt: readAt, Background: true, Steps: []thread.SetupStep{
			{Kind: thread.SetupStepFetch, Status: thread.SetupStepWarning, ProjectID: "p-1", ProjectName: "One", Ref: "origin/main", RefAt: readAt, Branch: "Feature/One", Existing: true, StartedAt: readAt, EndedAt: readAt, Warning: "offline"},
		}},
		ParentID: "s-00000000c003", AutoSavedAfter: 72 * time.Hour, SnoozeEndedBy: "#7 is merged",
		SnoozeEvent:      &thread.SnoozeEvent{Kind: thread.TargetPlugin, Target: "ci/deploy", Condition: thread.CondFired, Args: map[string]string{"env": "prod", "app": "web"}, Title: "Deploy finished", PluginName: "CI", Since: readAt},
		BackgroundShells: []thread.BackgroundShell{{TaskID: "b1", ToolUseID: "toolu_1", Description: "Dev server", Command: "make dev", StartedAt: readAt, Ports: []int{5173}}}, WakePending: true,
		AgentRuns: []thread.AgentRun{
			{ID: "a1", ToolUseID: "toolu_2", Description: "Look <around>", AgentType: "Explore", Model: "haiku", Effort: "low", SpawnDepth: 1, Background: true, StartedAt: readAt, ResumedAt: readAt, EndedAt: readAt,
				Status: thread.AgentDone, Activity: "Reading", LastTool: "Read", TotalTokens: 900, ToolUses: 3, DurationMS: 4000, Summary: "found it", NoteItemID: "note-1",
				Usage: []thread.UsageBucket{{Model: "claude-opus-5-5", Day: "2026-12-13", Requests: 1, Output: 100}}},
			{ID: "a2", ToolUseID: "toolu_3", ParentID: "a1", SpawnDepth: 2, Status: thread.AgentRunning, Error: "none yet"},
			{ID: "a3", SpawnDepth: 1}, // known only from its transcript
		},
		CacheExpiresAt: readAt.Add(time.Hour), Epoch: 2, ReseedPending: true, TranscriptMissing: true, ExitCode: 1, DisconnectReason: "idle",
		PluginEnvStale: true, PluginEnvChange: "CI_REGION", Owner: "plugin:demo", Kind: thread.KindResident, ResidentName: "scribe", // not Ember, whose chat no page reads
	}
}

// pageReads are the reads of pluginsdk/pageapi with results worth keeping.
func pageReads() []pageReadCase {
	target := `{"repo":"O/R","number":7}`
	at := func(more string) string { return `{"repo":"O/R","number":7,"head":"` + readHead + `"` + more + `}` }
	side := func(more string) string { return `{"repo":"O/R","number":7,"side":"` + readHead + `"` + more + `}` }
	viewer := gh.ViewerState{Authenticated: true, Viewer: &gh.Viewer{ID: "node", Login: "ada", Name: "Ada", AvatarURL: "https://avatars.githubusercontent.com/u/1", URL: "https://github.com/ada"}, FetchedAt: readAt}
	detail := func(p *operationPages) { p.gh.SetFullPullRequest("o/r", readDetail()) }
	checks := func(p *operationPages) {
		p.gh.SetPullRequest("o/r", gh.PullRequestDetail{
			PullRequest: gh.PullRequest{Number: 7, Repo: "o/r", URL: "https://github.com/o/r/pull/7", HeadSHA: readHead},
			Checks: []gh.CheckRun{
				{ID: "CR_kwDOAAAAAAAAAAI", CheckRunID: 2, WorkflowRunID: 1, Name: "test & <lint>", Workflow: "CI", Status: gh.StatusCompleted, Conclusion: gh.ConclusionFailure, App: "github-actions",
					URL: "https://github.com/o/r/actions/runs/1/job/2", StartedAt: readAt, CompletedAt: readAt.Add(time.Minute)},
				{ID: "deploy", Name: "deploy", Status: gh.StatusQueued},
			}, FetchedAt: readAt, LastError: "stale",
		})
	}
	truncatedChecks := func(p *operationPages) {
		p.gh.SetPullRequest("o/r", gh.PullRequestDetail{
			PullRequest: gh.PullRequest{Number: 7, Repo: "o/r", HeadSHA: readHead},
			Checks:      []gh.CheckRun{{ID: "lint", Name: "lint", Status: gh.StatusCompleted, Conclusion: gh.ConclusionSuccess}}, ChecksTruncated: true, FetchedAt: readAt,
		})
	}
	dashboard := func(p *operationPages) {
		p.gh.SetViewer(viewer)
		pr := branchStates()["full"].PullRequests[0]
		pr.State = gh.PullRequestOpen
		p.gh.SetDashboard(gh.Dashboard{Authored: []gh.PullRequest{pr, readDetail().PullRequest}, ReviewRequested: []gh.PullRequest{readDetail().PullRequest}, FetchedAt: readAt, LastError: "partial",
			AuthoredTotal: 112, ReviewRequestedTotal: 1, ReviewedTotal: 4, ReviewedElsewhere: 1, RecentlyMergedTotal: 3})
		p.gh.SetProjects(gh.ProjectPullRequests{Open: gh.ProjectList{PullRequests: []gh.PullRequest{pr}, Total: 90, WebQuery: "is:pr is:open (repo:o/r OR repo:o/s)"}, FetchedAt: readAt})
	}
	branch := `{"repo":"o/r","branch":"Feature/One"}`
	onBranch := func(state string) func(*operationPages) {
		return func(p *operationPages) { p.gh.SetBranchPullRequests(*branchStates()[state]) }
	}
	// checksPart is what a page that shows the checks selects: pr.get reads only those then.
	checksPart := []string{"pullRequest.number", "commit.sha", "commit.checks", "fetchedAt", "error"}
	repositories := func(p *operationPages) {
		p.gh.AddRepositories(gh.Repository{Owner: "O", Name: "R", Description: "One & <two>", Visibility: "PRIVATE", Archived: true, Fork: true, URL: "https://github.com/O/R"},
			gh.Repository{Owner: "o", Name: "s", Visibility: "PUBLIC", URL: "https://github.com/o/s"})
	}
	return append(threadReads(), []pageReadCase{
		{op: "pr.list", name: "signed-out", args: `{}`, watch: true, set: func(p *operationPages) {
			p.gh.SetViewer(gh.ViewerState{LastError: "not signed in: run `gh auth login`"})
		}},
		{op: "pr.list", name: "unpolled", args: `{}`, watch: true},
		{op: "pr.list", name: "full", args: `{}`, watch: true, set: dashboard},
		{op: "pr.list", name: "authored", args: `{"relation":"authored","limit":1}`, watch: true, set: dashboard},
		{op: "pr.list", name: "project", args: `{"relation":"project","state":"open"}`, watch: true, set: dashboard},
		{op: "pr.list", name: "branch-unpolled", args: branch, watch: true},
		{op: "pr.list", name: "branch-none", args: branch, watch: true, set: onBranch("none")},
		{op: "pr.list", name: "branch-offline", args: branch, watch: true, set: onBranch("offline")},
		{op: "pr.list", name: "branch-full", args: branch, watch: true, set: onBranch("full")},
		{op: "pr.get", name: "row", args: target, fields: []string{"pullRequest"}, watch: true, set: func(p *operationPages) {
			p.gh.SetDashboard(gh.Dashboard{ReviewRequested: []gh.PullRequest{readDetail().PullRequest}, ReviewRequestedTotal: 1, FetchedAt: readAt})
		}},
		{op: "repo.get", name: "found", args: `{"repo":"O/R"}`, set: repositories},
		{op: "repo.search", name: "found", args: `{"query":" o/ "}`, set: repositories},
		{op: "repo.search", name: "none", args: `{"query":"nothing"}`, set: repositories},
		{op: "pr.get", name: "full", args: target, watch: true, set: detail},
		{op: "pr.get", name: "pushed", args: target, watch: true, set: func(p *operationPages) {
			d := readDetail()
			d.Now = d.PullRequest
			d.Now.Repo, d.Now.HeadSHA, d.Now.BaseSHA, d.Now.Title, d.Now.UpdatedAt = "o/r", strings.Repeat("c", 40), strings.Repeat("d", 40), "Retitled since", readAt.Add(time.Minute)
			d.Now.Checks, d.Now.Additions, d.Now.Revision = gh.CheckRollup{State: gh.RollupPending, Total: 2, Pending: 2}, 99, 12
			d.PullRequest.Revision, d.Refreshing = 0, true
			p.gh.SetFullPullRequest("o/r", d)
		}},
		{op: "pr.reviewers", name: "found", args: `{"repo":"O/R","number":7,"query":"T"}`, watch: true, set: func(p *operationPages) {
			detail(p)
			p.gh.SetReviewerCandidates("o/r", 7, gh.ReviewerCandidates{Candidates: []gh.ReviewerCandidate{
				{ID: "U_1", Kind: gh.ReviewerUser, Login: "Tess", Name: "Tess & co", AvatarURL: "https://avatars.githubusercontent.com/u/2", Requested: true},
				{ID: "T_1", Kind: gh.ReviewerTeam, Login: "acme/tools"},
			}, More: true})
		}},
		{op: "diff.get", name: "pr-whole", args: at(""), set: func(p *operationPages) {
			detail(p)
			p.gh.SetPullRequestDiff("o/r", 7, gh.PullRequestDiff{HeadSHA: readHead, BaseSHA: readBase, Diff: "diff --git a/a b/a\n-<a>\n+é\n", FetchedAt: readAt})
		}},
		{op: "diff.get", name: "pr-empty", args: at(""), set: func(p *operationPages) {
			detail(p)
			p.gh.SetPullRequestDiff("o/r", 7, gh.PullRequestDiff{HeadSHA: readHead, BaseSHA: readBase, Truncated: true})
		}},
		{op: "diff.file", name: "pr-text", args: side(`,"path":"src/a.go"`), set: func(p *operationPages) {
			detail(p)
			p.gh.SetPullRequestFile("fork/repo", readHead, "src/a.go", gh.PullRequestFile{Contents: []byte("package a\n"), Truncated: true, Binary: true})
		}},
		{op: "diff.file", name: "pr-absent", args: side(`,"path":"src/b.go"`), set: func(p *operationPages) {
			detail(p)
			p.gh.SetPullRequestFile("fork/repo", readHead, "src/b.go", gh.PullRequestFile{NotFound: true})
		}},
		{op: "pr.image", name: "photo", args: `{"repo":"O/R","number":7,"url":"` + readPhoto + `"}`, set: detail},
		{op: "pr.get", name: "checks", args: `{"repo":"O/R","number":7}`, fields: checksPart, watch: true, set: checks},
		{op: "pr.get", name: "checks-thread", args: `{"repo":"o/r","number":7}`, fields: checksPart, plugin: `{}`, inThread: true, set: checks},
		{op: "pr.get", name: "checks-truncated", args: `{"repo":"o/r","number":7}`, fields: checksPart, set: truncatedChecks},
		// Where its tasks go, for the thread that asks: a plugin's tab's, and none for a file.
		{op: "pr.get", name: "work", args: `{"repo":"O/R","number":7}`, inThread: true,
			fields: []string{"work"}, watch: true, set: func(p *operationPages) {
				p.gh.SetDashboard(gh.Dashboard{ReviewRequested: []gh.PullRequest{readDetail().PullRequest}, ReviewRequestedTotal: 1, FetchedAt: readAt})
				p.projects.Put(project.Project{ID: "p-1", Path: "/src/r", Name: "r", GitHubSlug: "o/r"})
				p.threads.Put(thread.Thread{ID: tabThread, LinkedPullRequests: []thread.LinkedPullRequest{{Slug: "o/r", Number: 7}}})
				p.threads.Put(thread.Thread{ID: "s-00000000b002", LastActivityAt: readAt, LinkedPullRequests: []thread.LinkedPullRequest{
					{Slug: "o/r", Number: 7, Role: thread.LinkReview, ReviewHeadSHA: readHead, ReviewedAt: readAt}}})
			}},
		{op: "project.list", name: "full", args: `{}`, watch: true, set: func(p *operationPages) {
			p.projects.Put(project.Project{ID: "p-1", Path: "/src/one", Name: "One & <two>", RegisteredAt: readAt, DefaultBranch: "main", GitHubSlug: "o/r",
				OriginPath: "o/r", Remotes: []string{"origin"}, Git: true, IncludeIgnored: []string{".env"}, Error: "an error",
				Worktrees: []project.Worktree{{ProjectID: "p-1", Path: "/src/one", Branch: "main", Head: readHead, IsMain: true}}})
			p.projects.Put(project.Project{ID: "p-2", Path: "/src/two", Name: "two"})
		}},
		{op: "project.list", name: "none", args: `{}`},
		// The activity of its repository, which the GitHub store's polls find.
		{op: "project.list", name: "activity", args: `{"project":"p-1"}`, watch: true, set: func(p *operationPages) {
			p.projects.Put(project.Project{ID: "p-1", Path: "/src/one", Name: "one", GitHubSlug: "o/r", Git: true})
			_ = p.gh.Track("o/r")
			p.gh.SetActivity("o/r", gh.RepoActivity{
				DefaultBranch: gh.BranchCI{Branch: "main", SHA: readHead, Headline: "Fix <b>", CommittedAt: readAt, FetchedAt: readAt, LastError: "partial",
					Rollup:  gh.CheckRollup{State: gh.RollupFailure, Total: 2, Passed: 1, Failed: 1},
					Failing: []gh.CheckRun{{ID: "CR_kwDOAAAAAAAAAAM", CheckRunID: 3, WorkflowRunID: 1, Name: "lint", Status: gh.StatusCompleted, Conclusion: gh.ConclusionFailure, App: "github-actions"}}},
				Stats: gh.MonthlyStats{Months: []gh.MonthCount{{Month: "2026-12", Commits: 4, Merged: 2}}, CommitsSource: gh.CommitsFromSearch, FetchedAt: readAt},
			})
			merged := readDetail().PullRequest
			merged.State, merged.MergedAt = gh.PullRequestMerged, readAt
			other := merged
			other.Repo = "o/other"
			p.gh.SetDashboard(gh.Dashboard{RecentlyMerged: []gh.PullRequest{merged, other}, RecentlyMergedTotal: 60, FetchedAt: readAt})
		}},
		{op: "project.list", name: "record", args: `{}`, fields: []string{"items.name", "items.repo"}, watch: true, set: func(p *operationPages) {
			p.projects.Put(project.Project{ID: "p-1", Path: "/src/one", Name: "one", GitHubSlug: "o/r", Git: true})
			_ = p.gh.Track("o/r")
		}},
		{op: "workspace.list", name: "full", args: `{}`, watch: true, set: func(p *operationPages) {
			p.workspaces.Put(workspace.Workspace{ID: "w-1", Name: "Both", RootPath: "/src", Members: []string{"p-1", "p-2"}, DefaultPrimary: "p-1", ManagedDir: "/managed/w-1",
				CreatedAt: readAt, Instructions: "/managed/w-1/CLAUDE.md", Skills: []string{"deploy"}})
		}},
		{op: "workspace.list", name: "none", args: `{}`},
		{op: "workspace.list", name: "one", args: `{"workspace":"w-2"}`, set: func(p *operationPages) {
			p.workspaces.Put(workspace.Workspace{ID: "w-1", Name: "Both", CreatedAt: readAt})
			p.workspaces.Put(workspace.Workspace{ID: "w-2", Name: "Other", Members: []string{"p-1"}, CreatedAt: readAt})
		}},
	}...)
}

func compact(raw string) string {
	var b bytes.Buffer
	if err := json.Compact(&b, []byte(raw)); err != nil {
		return raw
	}
	return b.String()
}

type cannedImage struct{}

func (cannedImage) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.String() != readPhoto {
		return &http.Response{StatusCode: http.StatusNotFound, Body: http.NoBody}, nil
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(pngBytes))}, nil
}

// What each read gives each kind of page, byte for byte.
func TestPageReads(t *testing.T) {
	direct := http.DefaultTransport
	http.DefaultTransport = cannedImage{}
	t.Cleanup(func() { http.DefaultTransport = direct })
	for _, tc := range pageReads() {
		t.Run(tc.op+"/"+tc.name, func(t *testing.T) {
			p := newOperationPages(t)
			if tc.set != nil {
				tc.set(p)
			}
			if tc.inThread {
				p.mounted = p.mount(t.Context(), "thread", command.Context{ActiveThreadID: tabThread})
			}
			p.mounted.Command, p.file.Resource = tc.op, tc.op
			p.mounted.Select, p.file.Select = tc.fields, tc.fields
			args := [2]string{tc.args, tc.args}
			if tc.plugin != "" {
				args[0] = tc.plugin
			}
			got, errs := p.readEach(args)
			for i, err := range errs {
				if err != nil {
					t.Fatalf("page %d: %v", i, err)
				}
				got[i] = compact(got[i])
			}
			base := filepath.Join("..", "pageop", "testdata", tc.op, tc.name)
			if *updateReads {
				writeReads(t, base, got)
			}
			want := [2]string{readResult(t, base, "plugin"), readResult(t, base, "trusted")}
			if got != want {
				t.Errorf("plugin's page\n%s\nwant\n%s\ntrusted file\n%s\nwant\n%s", got[0], want[0], got[1], want[1])
			}
			if tc.watch {
				if first := p.watchSelecting(t.Context(), tc.args, tc.fields...)(); first != want {
					t.Errorf("watch\n%q\nwant\n%q", first, want)
				}
			}
		})
	}
}

func readResult(t *testing.T, base, page string) string {
	t.Helper()
	raw, err := os.ReadFile(base + ".json")
	if err != nil {
		if raw, err = os.ReadFile(base + "." + page + ".json"); err != nil {
			t.Fatal(err)
		}
	}
	return string(raw)
}

func writeReads(t *testing.T, base string, got [2]string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(base), 0o755); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{"": got[0]}
	if got[0] != got[1] {
		files = map[string]string{".plugin": got[0], ".trusted": got[1]}
	}
	for _, kind := range []string{"", ".plugin", ".trusted"} {
		path := base + kind + ".json"
		_ = os.Remove(path)
		if text, ok := files[kind]; ok {
			if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// diffRefusing is the GitHub service when a patch is more than GitHub writes.
type diffRefusing struct{ *Gh }

func (diffRefusing) GetPullRequestDiff(context.Context, *connect.Request[v1.GetPullRequestDiffRequest]) (*connect.Response[v1.GetPullRequestDiffResponse], error) {
	return nil, ghError(fmt.Errorf("%w: more than 300 files", gh.ErrFailedPrecondition))
}

// A page can tell the failures apart that it should act on: what is not there, what changed
// since the page looked, what works again later, what is too much.
func TestPageCallFailures(t *testing.T) {
	const target = `{"repo":"o/r","number":7}`
	at := func(head, more string) string {
		return `{"repo":"o/r","number":7,"head":"` + head + `"` + more + `}`
	}
	side := func(head, more string) string {
		return `{"repo":"o/r","number":7,"side":"` + head + `"` + more + `}`
	}
	detail := func(p *operationPages) { p.gh.SetFullPullRequest("o/r", readDetail()) }
	fails := func(err error) func(*operationPages) { return func(p *operationPages) { p.gh.SetError(err) } }
	row, checks := []string{"pullRequest"}, []string{"commit.checks"}
	for _, tc := range []struct {
		op, args string
		set      func(*operationPages)
		code     string
		fields   []string
	}{
		{"pr.get", target, nil, "not-found", nil},
		{"pr.get", target, fails(gh.ErrNotAuthenticated), "unavailable", nil},
		{"pr.get", target, fails(gh.ErrRateLimited), "unavailable", nil},
		{"pr.get", target, fails(gh.ErrNetwork), "unavailable", nil},
		{"pr.reviewers", target, nil, "not-found", nil},
		{"pr.get", target, nil, "not-found", checks},
		{"pr.get", target, fails(gh.ErrNotAuthenticated), "unavailable", checks},
		{"pr.get", target, nil, "not-found", row},
		{"pr.get", target, fails(gh.ErrNetwork), "unavailable", row},
		{"repo.get", `{"repo":"o/r"}`, nil, "not-found", nil},
		{"repo.get", `{"repo":"o/r"}`, fails(gh.ErrNotAuthenticated), "unavailable", nil},
		{"repo.search", `{"query":"a"}`, fails(gh.ErrRateLimited), "unavailable", nil},
		{"diff.get", at(readHead, ""), nil, "not-found", nil},
		{"diff.get", at(readHead, ""), detail, "too-large", nil},
		{"diff.get", at(readBase, ""), detail, "changed", nil},
		{"diff.file", side(readHead, `,"path":"a"`), fails(gh.ErrNetwork), "unavailable", nil},
		{"diff.file", side(readBase, `,"path":"a"`), detail, "changed", nil},
		{"pr.image", `{"repo":"o/r","number":7,"url":"` + readPhoto + `2"}`, detail, "not-found", nil},
		{"thread.read", `{"thread":"` + tabThread + `"}`, nil, "not-found", nil},
		{"thread.list", `{"thread":["` + tabThread + `"]}`, nil, "not-found", nil},
	} {
		t.Run(strings.Join(append([]string{tc.op, tc.code}, tc.fields...), " "), func(t *testing.T) {
			p := operationPagesOf(t, func(h *Gh) pageop.GitHub { return diffRefusing{h} })
			if tc.set != nil {
				tc.set(p)
			}
			p.mounted.Command, p.file.Resource = tc.op, tc.op
			p.mounted.Select, p.file.Select = tc.fields, tc.fields
			got, errs := p.readEach([2]string{tc.args, tc.args})
			for i, err := range errs {
				if err == nil || failureCode(t, err) != tc.code {
					t.Errorf("page %d: %s %v, want %s", i, got[i], err, tc.code)
				}
			}
		})
	}
}
