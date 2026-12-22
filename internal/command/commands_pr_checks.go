package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// PullRequestChecksBackend reads a pull request with its head commit's checks
// (GhService.GetPullRequest, served from the gh store's cache).
type PullRequestChecksBackend interface {
	GetPullRequest(context.Context, *connect.Request[v1.GetPullRequestRequest]) (*connect.Response[v1.GetPullRequestResponse], error)
}

var (
	_ PullRequestChecksBackend = codefoundryv1connect.GhServiceHandler(nil)
	_ PullRequestChecksBackend = codefoundryv1connect.GhServiceClient(nil)
)

// RegisterPullRequestChecks registers pr.checks, which prints what the read of its name gives.
func RegisterPullRequestChecks(r *Registry) error {
	return r.Register(Command{
		Name:      "pr.checks",
		NoPalette: true,
		ReadOnly:  true,
		Title:     "List Pull Request Checks",
		Description: "List the checks on a pull request's head commit: name, workflow, status, conclusion, the GitHub App " +
			"that ran it (provider: github-actions, another app, or status for commit statuses), its details URL, and " +
			"when it started and ended. A commit with more checks than are fetched says so (checks.more). " +
			"Name the pull request (repo and number) or a thread (--thread, " +
			"--context-thread): its branch's pull request, else the newest one Claude linked. Cached for about 30 s, " +
			"and fetched again once the GitHub poll sees the pull request move.",
		Category:     "Pull Request",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "repo", Type: String, Positional: true, Description: `GitHub repository, "owner/name"`},
			{Name: "number", Type: Int, Positional: true, Description: "Pull request number"},
			// A page names no thread: its tab's is the one it means.
			{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID, CLIOnly: true, Description: "A thread whose pull request it is: that of its branch, else the newest one it linked" + IDHelp},
		},
		JSON: reflect.TypeFor[pageapi.PullRequestChecks](),
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			repo, number := strings.TrimSpace(a.String("repo")), a.Int("number")
			more := map[string]any{}
			switch {
			case repo != "" && number > 0:
			case repo != "" || a.Has("number"):
				if err := checkPullRequestArgs(a); err != nil {
					return Result{}, err
				}
			case a.String("thread") != "":
				more["thread"] = a.String("thread")
			default:
				return Result{}, InvalidArg("repo", "name a pull request (repo and number) or a thread (--thread)")
			}
			// The read's own: the repository as it has it, the checks as a page watching them sees them.
			out, ok, err := sameRead[pageapi.PullRequestChecks](ctx, r, c, "pr.checks", a, more)
			if err != nil {
				return Result{}, err
			}
			if !ok {
				return Result{}, Failed(errors.New("the app's data cannot be read here"))
			}
			counts := countsLine(out.Checks)
			if counts == noChecks {
				// Not worth failing for: without it the line is only less exact.
				if pr, ok, err := readAs[pageapi.PullRequest](ctx, r, c, "pr.get", map[string]any{"repo": out.Repo, "number": out.Number}); ok && err == nil {
					counts = noChecksLine(pr, time.Now())
				}
			}
			return Result{Message: formatChecks(out, counts), JSON: out}, nil
		},
	})
}

// ReadPullRequestChecks is what pr.checks prints of a pull request.
func ReadPullRequestChecks(ctx context.Context, b PullRequestChecksBackend, repo string, number int) (pageapi.PullRequestChecks, error) {
	res, err := b.GetPullRequest(ctx, connect.NewRequest(&v1.GetPullRequestRequest{RepoSlug: repo, Number: int32(number)}))
	if err != nil {
		return pageapi.PullRequestChecks{}, err
	}
	pr := res.Msg.GetPullRequest()
	rollup := pr.GetChecks()
	out := pageapi.PullRequestChecks{Repo: repo, Number: int32(number), URL: pr.GetUrl(), HeadSHA: pr.GetHeadSha(),
		Checks: pageapi.Checks{
			CheckRollup: pageapi.CheckRollup{
				State: pageapi.CheckRollupState(knownWord(publicvalue.Of(rollup.GetState()), pageapi.CheckRollupState("").Values())),
				Total: rollup.GetTotal(), Passed: rollup.GetPassed(), Failed: rollup.GetFailed(), Pending: rollup.GetPending(), Skipped: rollup.GetSkipped(),
			},
			Items: []pageapi.Check{}, More: res.Msg.GetChecksTruncated(),
		},
		Error: res.Msg.GetLastError()}
	if t := res.Msg.GetFetchedAt(); t != nil {
		out.FetchedAt = t.AsTime()
	}
	for _, c := range res.Msg.GetChecks() {
		out.Checks.Items = append(out.Checks.Items, CheckOf(c))
	}
	return out, nil
}

// CheckOf is a check as the contract has it, in pr.checks and in pr.detail alike.
func CheckOf(c *v1.CheckRun) pageapi.Check {
	out := pageapi.Check{ID: c.GetId(), CheckRunID: int(c.GetCheckRunId()), WorkflowRunID: int(c.GetWorkflowRunId()), Name: c.GetName(), Workflow: c.GetWorkflow(), App: c.GetApp(), Provider: pluginsdk.CheckProvider(c.GetApp(), c.GetUrl()),
		Status:      pageapi.CheckStatus(knownWord(publicvalue.Of(c.GetStatus()), pageapi.CheckStatus("").Values())),
		Conclusion:  pageapi.CheckConclusion(knownWord(publicvalue.Of(c.GetConclusion()), pageapi.CheckConclusion("").Values())),
		Description: c.GetDescription(), URL: c.GetUrl()}
	if t := c.GetStartedAt(); t != nil {
		out.StartedAt = t.AsTime()
	}
	if t := c.GetCompletedAt(); t != nil {
		out.EndedAt = t.AsTime()
	}
	return out
}

// knownWord is w if it is one of words, else "": GitHub's sets grow.
func knownWord(w string, words []string) string {
	if !slices.Contains(words, w) {
		return ""
	}
	return w
}

const noChecks = "no checks"

// checksAppearWithin is how long after a pull request changed no checks may only mean that
// GitHub has not listed them yet.
const checksAppearWithin = 2 * time.Minute

// noChecksLine is noChecks, or that there are none yet when the pull request, which has none,
// was opened or changed (a push) so recently that they may still come: whoever reads "no
// checks" may merge.
func noChecksLine(pr pageapi.PullRequest, now time.Time) string {
	since := max(time.Second, now.Sub(pr.UpdatedAt)) // GitHub's clock may be ahead
	if pr.State != "open" || pr.UpdatedAt.IsZero() || since >= checksAppearWithin {
		return noChecks
	}
	return "no checks yet: the pull request changed " + shortDuration(since) + " ago, and GitHub can take a minute to list them"
}

// countsLine is what the counts say, above the checks: "pending: 1 pending, 2 passed". The
// counts may be newer than the list, so an empty list is "no checks" only when nothing is
// counted either.
func countsLine(c pageapi.Checks) string {
	if c.State == "" && c.Total == 0 && len(c.Items) == 0 {
		return noChecks
	}
	var counts []string
	for _, n := range []struct {
		n    int32
		what string
	}{{c.Failed, "failed"}, {c.Pending, "pending"}, {c.Passed, "passed"}, {c.Skipped, "skipped"}} {
		if n.n > 0 {
			counts = append(counts, fmt.Sprintf("%d %s", n.n, n.what))
		}
	}
	line := cmp.Or(string(c.State), "checks")
	if len(counts) > 0 {
		line += ": " + strings.Join(counts, ", ")
	}
	if len(c.Items) == 0 {
		line += " (not listed yet)"
	}
	return line
}

// formatChecks is p's text; counts is the line above the checks.
func formatChecks(p pageapi.PullRequestChecks, counts string) string {
	var sb strings.Builder
	fmt.Fprintf(&sb, "%s#%d", p.Repo, p.Number)
	if p.URL != "" {
		sb.WriteString(" " + p.URL)
	}
	if p.Error != "" {
		sb.WriteString(" (cached; refresh failed: " + p.Error + ")")
	}
	if p.Checks.More {
		_, _ = fmt.Fprintf(&sb, " (incomplete: lists %d", len(p.Checks.Items))
		if int(p.Checks.Total) > len(p.Checks.Items) {
			_, _ = fmt.Fprintf(&sb, " of %d", p.Checks.Total)
		}
		sb.WriteString(" checks)")
	}
	sb.WriteString("\n" + counts)
	if len(p.Checks.Items) == 0 {
		return sb.String()
	}
	sb.WriteString("\n")
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "NAME\tSTATUS\tPROVIDER\tSTARTED\tENDED\tURL")
	stamp := func(t time.Time) string {
		if t.IsZero() {
			return "-"
		}
		return t.Local().Format("01-02 15:04")
	}
	for _, c := range p.Checks.Items {
		name := c.Name
		if c.Workflow != "" {
			name = c.Workflow + " / " + c.Name
		}
		status := string(c.Status)
		if c.Conclusion != "" {
			status = string(c.Conclusion)
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", name, status, c.Provider, stamp(c.StartedAt), stamp(c.EndedAt), c.URL)
	}
	_ = tw.Flush()
	return strings.TrimRight(sb.String(), "\n")
}
