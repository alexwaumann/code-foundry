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
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// GetPullRequestResult is what Gh.GetPullRequest gives.
type GetPullRequestResult struct {
	PullRequest *v1.PullRequest
	// Checks on the head commit.
	Checks    []*v1.CheckRun
	FetchedAt time.Time
	LastError string
	// The head commit has more checks than the daemon fetches: checks lacks some, while
	// PullParams.checks counts them all.
	ChecksTruncated bool
}

// PullRequestChecksBackend reads a pull request with its head commit's checks,
// from the gh store's cache.
type PullRequestChecksBackend interface {
	GetPullRequest(ctx context.Context, repoSlug string, number int) (*GetPullRequestResult, error)
}

// RegisterPullRequestGet registers pr.get, which prints what the read of its name gives: a pull
// request with its checks, or with --fresh as GitHub has it now.
func RegisterPullRequestGet(r *Registry) error {
	return r.Register(Command{
		Name:      "pr.get",
		NoPalette: true,
		ReadOnly:  true,
		Title:     "Show Pull Request",
		Description: "Show a pull request with the checks on its head commit: name, workflow, status, conclusion, the GitHub App " +
			"that ran it (provider: github-actions, another app, or status for commit statuses), its details URL, and " +
			"when it started and ended; with --json also its reviews, conversations, commits, mergeability and where a task about it goes (work). A commit with more checks than are fetched says so (commit.checks.more), and " +
			"commit.checks.mayAppearUntil that there are none yet, as the pull request changed moments ago. " +
			"Name the pull request (repo and number) or a thread (--thread, " +
			"--context-thread): its branch's pull request, else the newest one Claude linked. From the app's copy, which the GitHub poll " +
			"keeps current; --fresh asks GitHub now.",
		Category:     "Pull Request",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "repo", Type: String, Positional: true, Description: `GitHub repository, "owner/name"`},
			{Name: "number", Type: Int, Positional: true, Description: "Pull request number"},
			// A page names no thread: its tab's is the one it means.
			{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID, CLIOnly: true, Description: "A thread whose pull request it is: that of its branch, else the newest one it linked. " +
				"With repo and number, the thread that asks, for work" + IDHelp},
			{Name: "fresh", Type: Bool, Description: "Ask GitHub now rather than give the app's copy"},
		},
		// As pr.close's row: the title of what was a command of its own.
		Rows: []Row{{Args: map[string]string{"fresh": "true"}, Title: "Refresh Pull Request", NoPalette: true, NoKeybinding: true}},
		JSON: reflect.TypeFor[pageapi.PullRequestDetail](),
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			repo, number := strings.TrimSpace(a.String("repo")), a.Int("number")
			more := map[string]any{}
			if t := a.String("thread"); t != "" {
				more["thread"] = t
			}
			switch {
			case repo != "" && number > 0:
			case repo != "" || a.Has("number"):
				if err := checkPullRequestArgs(a); err != nil {
					return Result{}, err
				}
			case a.String("thread") != "":
			default:
				return Result{}, InvalidArg("repo", "name a pull request (repo and number) or a thread (--thread)")
			}
			out, ok, err := sameRead[pageapi.PullRequestDetail](ctx, r, c, "pr.get", a, more)
			if err != nil {
				return Result{}, err
			}
			if !ok {
				return Result{}, Failed(errors.New("the app's data cannot be read here"))
			}
			if a.Bool("fresh") && out.Error != "" {
				// The daemon answered with its copy from before: asking GitHub failed.
				return Result{}, connect.NewError(connect.CodeUnavailable,
					fmt.Errorf("asking GitHub for #%d failed, the app's copy is unchanged: %s", out.PullRequest.Number, out.Error))
			}
			return Result{Message: formatPullRequest(out, time.Now()), JSON: out}, nil
		},
	})
}

// PullRequestChecks are the checks of a pull request's head, as the part of pr.get that has only
// those reads them.
type PullRequestChecks struct {
	PullRequest *v1.PullRequest
	Checks      pageapi.Checks
	FetchedAt   time.Time
	Error       string // why the checks are older than they should be: the last fetch failed
}

// ReadPullRequestChecks are the checks of a pull request, from the app's copy.
func ReadPullRequestChecks(ctx context.Context, b PullRequestChecksBackend, repo string, number int) (PullRequestChecks, error) {
	res, err := b.GetPullRequest(ctx, repo, number)
	if err != nil {
		return PullRequestChecks{}, err
	}
	pr := res.PullRequest
	rollup := pr.GetChecks()
	out := PullRequestChecks{PullRequest: pr,
		Checks: pageapi.Checks{
			CheckRollup: pageapi.CheckRollup{
				State: pageapi.CheckRollupState(knownWord(publicvalue.Of(rollup.GetState()), pageapi.CheckRollupState("").Values())),
				Total: rollup.GetTotal(), Passed: rollup.GetPassed(), Failed: rollup.GetFailed(), Pending: rollup.GetPending(), Skipped: rollup.GetSkipped(),
			},
			Items: []pageapi.Check{}, More: res.ChecksTruncated,
		},
		FetchedAt: res.FetchedAt.UTC(), Error: res.LastError}
	for _, c := range res.Checks {
		out.Checks.Items = append(out.Checks.Items, CheckOf(c))
	}
	out.Checks.MayAppearUntil = ChecksMayAppearUntil(out.Checks, pr, time.Now())
	return out, nil
}

// CheckOf is a check as the contract has it, in every part of pr.get.
func CheckOf(c *v1.CheckRun) pageapi.Check {
	out := pageapi.Check{ID: c.GetId(), CheckRunID: int(c.GetCheckRunId()), WorkflowRunID: int(c.GetWorkflowRunId()), Name: c.GetName(), Workflow: c.GetWorkflow(), App: c.GetApp(), Provider: publicvalue.CheckProvider(c.GetApp(), c.GetUrl()),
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

// checksAppearWithin is how long after a pull request changed no checks may only mean that
// GitHub has not listed them yet.
const checksAppearWithin = 2 * time.Minute

// ChecksMayAppearUntil is pageapi.Checks.MayAppearUntil of c, the checks of pr's head: whoever
// reads that there are none may merge. Zero when there are some, or no more are to be expected.
func ChecksMayAppearUntil(c pageapi.Checks, pr *v1.PullRequest, now time.Time) time.Time {
	if !withoutChecks(c) || pr.GetState() != v1.PullRequestState_PULL_REQUEST_STATE_OPEN || pr.GetUpdatedAt() == nil {
		return time.Time{}
	}
	until := pr.GetUpdatedAt().AsTime().Add(checksAppearWithin)
	if !until.After(now) {
		return time.Time{}
	}
	return until
}

// withoutChecks reports whether c has none. The counts may be newer than the list, so an empty
// list says so only when nothing is counted either.
func withoutChecks(c pageapi.Checks) bool {
	return c.State == "" && c.Total == 0 && len(c.Items) == 0
}

// countsLine is what the counts say, above the checks: "pending: 1 pending, 2 passed".
func countsLine(c pageapi.Checks, now time.Time) string {
	if withoutChecks(c) {
		if !c.MayAppearUntil.After(now) {
			return "no checks"
		}
		since := max(time.Second, checksAppearWithin-c.MayAppearUntil.Sub(now)) // GitHub's clock may be ahead
		return "no checks yet: the pull request changed " + shortDuration(since) + " ago, and GitHub can take a minute to list them"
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

// mergeText says what keeps the user from merging an open pull request now, as the daemon decides
// it (pr.merge holds to the same), or what GitHub has not said yet. "" when nothing does, and for
// a detail read without it, such as the checks alone: silence claims nothing.
func mergeText(p pageapi.PullRequest, m pageapi.Merging) string {
	switch {
	case p.State != "open":
		return ""
	case m.Blocker != "":
		return "Cannot merge: " + m.Reason
	case m.Unknown:
		return "Merge: " + m.Reason
	}
	return ""
}

// formatPullRequest is pr.get's text: the pull request, and the checks of the commit that the
// rest of it is of.
func formatPullRequest(d pageapi.PullRequestDetail, now time.Time) string {
	p := d.PullRequest
	var sb strings.Builder
	fmt.Fprintf(&sb, "%s#%d", p.Repo, p.Number)
	if p.Title != "" {
		sb.WriteString(" " + p.Title)
	}
	if p.State != "" {
		state := string(p.State)
		if p.Draft && p.State == "open" {
			state = "draft"
		}
		if p.Status != "" && string(p.Status) != state {
			state += ", " + string(p.Status)
		}
		sb.WriteString(" (" + state + ")")
	}
	if p.URL != "" {
		sb.WriteString(" " + p.URL)
	}
	if d.Error != "" {
		sb.WriteString(" (cached; refresh failed: " + d.Error + ")")
	}
	if n := needsText(p.Needs); n != "" {
		sb.WriteString("\n" + strings.ToUpper(n[:1]) + n[1:])
	}
	if m := mergeText(p, d.Merging); m != "" {
		sb.WriteString("\n" + m)
	}
	return formatChecks(&sb, d.Commit.Checks, now)
}

// formatChecks writes the checks after the line in sb, and gives the whole.
func formatChecks(sb *strings.Builder, checks pageapi.Checks, now time.Time) string {
	if checks.More {
		_, _ = fmt.Fprintf(sb, " (incomplete: lists %d", len(checks.Items))
		if int(checks.Total) > len(checks.Items) {
			_, _ = fmt.Fprintf(sb, " of %d", checks.Total)
		}
		sb.WriteString(" checks)")
	}
	sb.WriteString("\n" + countsLine(checks, now))
	if len(checks.Items) == 0 {
		return sb.String()
	}
	sb.WriteString("\n")
	tw := tabwriter.NewWriter(sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "NAME\tSTATUS\tPROVIDER\tSTARTED\tENDED\tURL")
	stamp := func(t time.Time) string {
		if t.IsZero() {
			return "-"
		}
		return t.Local().Format("01-02 15:04")
	}
	for _, c := range checks.Items {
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
