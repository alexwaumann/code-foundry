package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// report posts a finished sweep: the commit status, the main-red issue, and on green the
// tip release. GitHub's side is best effort: what failed is logged, and the sweep counts.
func (s *sweeper) report(ctx context.Context, st *state, r *result) error {
	if r.Green {
		return s.green(ctx, st, r)
	}
	b, _ := os.ReadFile(r.Log)
	_, lines := failures(b)
	r.Merged, r.Since = s.mergedSince(ctx, st.Green, r.SHA)
	r.Fixes = countFixes(s.cfg, r.Merged)
	st.Red = true
	body := redBody(s.cfg, r, lines)
	num, url, err := s.issue(ctx)
	if err != nil {
		s.logf("finding the %s issue: %v", s.cfg.Label, err)
	}
	if num != "" {
		if _, err := s.x.out(ctx, "", body, "gh", "issue", "comment", num, "--repo", s.cfg.Issues, "--body-file", "-"); err != nil {
			s.logf("commenting on %s: %v", url, err)
		}
	} else if err == nil {
		_, _ = s.x.out(ctx, "", "", "gh", "label", "create", s.cfg.Label, "--repo", s.cfg.Issues, "--color", "B60205", "--description", "The sweep on main is red")
		out, err := s.x.out(ctx, "", body, "gh", "issue", "create", "--repo", s.cfg.Issues, "--title", "main is red", "--label", s.cfg.Label, "--body-file", "-")
		if err != nil {
			s.logf("opening the %s issue: %v", s.cfg.Label, err)
		} else {
			url = lastLine(out)
		}
	}
	r.Issue = url
	target := url
	if target == "" {
		target = s.docURL()
	}
	s.post(ctx, r.SHA, "failure", describe(false, r.Tree, r.Failing), target)
	return nil
}

func (s *sweeper) green(ctx context.Context, st *state, r *result) error {
	s.post(ctx, r.SHA, "success", describe(true, r.Tree, nil), s.docURL())
	if num, url, err := s.issue(ctx); err != nil {
		s.logf("finding the %s issue: %v", s.cfg.Label, err)
	} else if num != "" {
		msg := fmt.Sprintf("Green again at %s (local sweep, tree %s).", short(r.SHA), short(r.Tree))
		if _, err := s.x.out(ctx, "", "", "gh", "issue", "close", num, "--repo", s.cfg.Issues, "--comment", msg); err != nil {
			s.logf("closing %s: %v", url, err)
		}
	}
	st.Green = r.SHA
	if s.cfg.Release {
		if _, err := s.x.out(ctx, "", "", "gh", "workflow", "run", "release.yml", "--repo", s.cfg.Repo, "--ref", "main",
			"-f", "channel=tip", "-f", "commit="+r.SHA); err != nil {
			s.logf("starting the tip release of %s: %v", short(r.SHA), err)
		} else {
			s.logf("started the tip release of %s", short(r.SHA))
		}
	}
	return nil
}

// issue is the open main-red issue's number and URL, or none.
func (s *sweeper) issue(ctx context.Context) (string, string, error) {
	out, err := s.x.out(ctx, "", "", "gh", "issue", "list", "--repo", s.cfg.Issues, "--label", s.cfg.Label, "--state", "open",
		"--limit", "1", "--json", "number,url", "--jq", `.[0] | select(.) | "\(.number) \(.url)"`)
	if err != nil || out == "" {
		return "", "", err
	}
	num, url, _ := strings.Cut(out, " ")
	return num, url, nil
}

var mergeSubject = regexp.MustCompile(`^Merge pull request #([0-9]+) from [^/]+/(.+)$`)

// mergedSince lists the pull requests merged between the last green sweep and sha, from
// the clone's first-parent history, as Markdown list items; and the green commit. Without
// a green sweep remembered it asks GitHub for the newest one (scripts/sweep-green.sh).
func (s *sweeper) mergedSince(ctx context.Context, green, sha string) ([]string, string) {
	if green == "" {
		script := filepath.Join(s.cfg.Work, "scripts", "sweep-green.sh")
		if _, err := os.Stat(script); err == nil {
			green, _ = s.x.out(ctx, s.cfg.Work, "", "bash", script, s.cfg.Repo, s.cfg.Branch, s.cfg.Context)
		}
	}
	if green == "" {
		return nil, ""
	}
	out, err := s.git(ctx, "log", "--first-parent", "--format=%s", green+".."+sha)
	if err != nil {
		return nil, green
	}
	return mergedPRs(out), green
}

func mergedPRs(subjects string) []string {
	var prs []string
	for _, line := range strings.Split(subjects, "\n") {
		if m := mergeSubject.FindStringSubmatch(line); m != nil {
			prs = append(prs, fmt.Sprintf("- #%s (`%s`)", m[1], m[2]))
		}
	}
	return prs
}

// redBody is a red sweep's issue or comment. Paths under the home folder are written
// from ~, so that nothing of the machine's user is published.
func redBody(c *config, r *result, lines []string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "The local sweep of `%s` failed at %s (tree %s) after %s.\n\n", c.Branch, r.SHA, short(r.Tree), r.Took)
	fmt.Fprintf(&b, "Failing: %s\n", strings.Join(r.Failing, ", "))
	if len(lines) > 0 {
		b.WriteString("\n```\n" + strings.Join(lines, "\n") + "\n```\n")
	}
	fmt.Fprintf(&b, "\nThe whole log is on the Mac that ran the sweep: `%s`.\n", tilde(r.Log))
	switch {
	case r.Since == "":
		b.WriteString("\nNo green sweep is known to list the pull requests merged since.\n")
	case len(r.Merged) == 0:
		fmt.Fprintf(&b, "\nNo pull request merged since the last green sweep (%s).\n", short(r.Since))
	default:
		fmt.Fprintf(&b, "\nMerged since the last green sweep (%s):\n\n%s\n", short(r.Since), strings.Join(r.Merged, "\n"))
	}
	b.WriteString("\nTips are not published while main is red; the next green sweep closes this issue.")
	if c.Agents {
		fmt.Fprintf(&b, " The sweep's coordinator thread in T3 Code (\"%s\") fixes it, and a new reviewer it starts for each fix reviews and merges it (`docs/notes/local-sweep.md`).", c.coordinatorTitle())
	}
	b.WriteString("\n")
	return tildeAll(b.String())
}

func tilde(p string) string {
	if home, err := os.UserHomeDir(); err == nil && home != "" && strings.HasPrefix(p, home+"/") {
		return "~" + p[len(home):]
	}
	return p
}

func tildeAll(s string) string {
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return strings.ReplaceAll(s, home+"/", "~/")
	}
	return s
}

func lastLine(s string) string {
	s = strings.TrimSpace(s)
	return s[strings.LastIndex(s, "\n")+1:]
}
