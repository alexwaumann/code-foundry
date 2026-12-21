package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// The agents (docs/notes/local-sweep.md): one coordinator thread in T3 Code per swept
// branch, made once and told of every red sweep and of the green one that ends a red
// stretch. It fixes the branch itself and has one reviewer thread of its own review each
// fix. The sweep starts no other thread: T3's CLI can make a thread and message one, but
// not pin one, clear one's context or notify, so the coordinator does those with its own
// tools. Their briefs are in the repository (scripts/sweep/), and every message asks the
// coordinator to read them again at the swept commit.

const (
	coordinatorBrief = "scripts/sweep/coordinator.md"
	reviewerBrief    = "scripts/sweep/reviewer.md"
)

// fixPrefix starts the name of every fix branch the coordinator makes: the sweep counts the
// merges of such branches since the last green sweep.
func (c *config) fixPrefix() string {
	if c.Branch == "main" {
		return "fix/main-red-"
	}
	return c.Branch + "-fix-"
}

func (c *config) coordinatorTitle() string { return "Sweep coordinator: " + c.Branch }

// countFixes is how many of the merged pull requests (list items from mergedPRs) came from
// a fix branch.
func countFixes(c *config, merged []string) int {
	n := 0
	for _, m := range merged {
		if strings.Contains(m, "(`"+c.fixPrefix()) {
			n++
		}
	}
	return n
}

// tell sends the coordinator the newest sweep, once: every red one, and the first green one
// after red. A message that could not be sent (T3 Code not running) is sent on a later tick.
func (s *sweeper) tell(ctx context.Context, st *state) error {
	r := st.Last
	if r == nil || st.Told == r.SHA {
		return nil
	}
	if r.Green && !st.Red {
		st.Told = r.SHA
		return nil
	}
	if err := s.send(ctx, st, message(s.cfg, r)); err != nil {
		return err
	}
	st.Told = r.SHA
	if r.Green {
		st.Red = false
	}
	return nil
}

// send messages the coordinator, making it first if there is none or it is gone. A busy
// coordinator gets the message as its next turn; nothing is interrupted.
func (s *sweeper) send(ctx context.Context, st *state, msg string) error {
	if st.Coordinator != nil {
		alive, err := s.alive(ctx, st.Coordinator.ID)
		if err != nil {
			return err
		}
		if alive {
			_, err := s.x.out(ctx, "", msg, "t3", "thread", "send", st.Coordinator.ID, "-")
			if err == nil {
				s.logf("told the coordinator (%s)", st.Coordinator.ID)
			}
			return err
		}
		s.logf("the coordinator %s is gone; making a new one", st.Coordinator.ID)
		s.comment(ctx, fmt.Sprintf("The sweep's coordinator thread was gone (deleted or archived), so the sweep made a new one: \"%s\" in T3 Code.", s.cfg.coordinatorTitle()))
	}
	th, err := s.startCoordinator(ctx, msg)
	if err != nil {
		return err
	}
	st.Coordinator = th
	return nil
}

// alive says whether a thread is still there: not deleted, not archived. Any other error
// (T3 Code not running) is an error, not a verdict.
func (s *sweeper) alive(ctx context.Context, id string) (bool, error) {
	out, err := s.x.out(ctx, "", "", "t3", "thread", "show", id, "--json", "--messages", "0")
	if err != nil {
		if strings.Contains(err.Error(), "no longer available") || strings.Contains(out, "no longer available") {
			return false, nil
		}
		return false, err
	}
	var t struct {
		Thread struct {
			Archived bool `json:"archived"`
		} `json:"thread"`
	}
	if err := json.Unmarshal([]byte(out), &t); err != nil {
		return false, fmt.Errorf("t3 thread show: %w", err)
	}
	return !t.Thread.Archived, nil
}

var uuid = regexp.MustCompile(`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`)

// startCoordinator makes the coordinator in the project, in a worktree of its own made
// from the swept branch, with msg as its first message, and writes its id where the
// reviewer's brief finds it.
func (s *sweeper) startCoordinator(ctx context.Context, msg string) (*thread, error) {
	c := s.cfg
	if c.Project == "" {
		return nil, fmt.Errorf("no -project to start the coordinator in")
	}
	if _, err := s.x.out(ctx, c.Project, "", "git", "fetch", "--quiet", "origin", c.Branch); err != nil {
		return nil, err
	}
	args := []string{"thread", "start", c.Project, "-", "--title", c.coordinatorTitle(),
		"--worktree", "origin/" + c.Branch, "--branch", "sweep/coordinator-" + c.target(), "--json"}
	if c.Model != "" {
		if c.Provider != "" {
			args = append(args, "--provider", c.Provider)
		}
		args = append(args, "--model", c.Model)
	}
	out, err := s.x.out(ctx, c.Project, msg, "t3", args...)
	if err != nil {
		return nil, err
	}
	var started struct {
		ThreadID string `json:"threadId"`
		Link     string `json:"link"`
		Thread   struct {
			ThreadID string `json:"threadId"`
			Link     string `json:"link"`
		} `json:"thread"`
	}
	_ = json.Unmarshal([]byte(out), &started)
	th := &thread{ID: started.ThreadID, Link: started.Link}
	if th.ID == "" {
		th.ID, th.Link = started.Thread.ThreadID, started.Thread.Link
	}
	if th.ID == "" {
		th.ID = uuid.FindString(out)
	}
	if th.ID == "" {
		return nil, fmt.Errorf("t3 thread start printed no thread id: %q", out)
	}
	if err := os.WriteFile(filepath.Join(c.State, "coordinator"), []byte(th.ID+"\n"), 0o644); err != nil {
		return nil, err
	}
	s.logf("made the coordinator %q: %s", c.coordinatorTitle(), th.ID)
	return th, nil
}

// message is what the coordinator is told of a sweep. It carries the facts; what to do is
// in the brief, which it reads again at the swept commit.
func message(c *config, r *result) string {
	var b strings.Builder
	head := fmt.Sprintf("Red sweep of `%s` at %s", c.Branch, r.SHA)
	if r.Green {
		head = fmt.Sprintf("Green sweep of `%s` at %s: the red stretch is over", c.Branch, r.SHA)
	}
	fmt.Fprintf(&b, "%s (tree %s, %s).\n\n", head, short(r.Tree), r.Took)
	fmt.Fprintf(&b, "Read your brief again before you act, as it is at that commit: `git fetch --quiet origin && git show %s:%s`. It overrides what you remember. The reviewer's is `%s` at the same commit.\n\n", r.SHA, coordinatorBrief, reviewerBrief)
	fmt.Fprintf(&b, "- Repository: %s; branch swept: `%s`; fix branches start `%s`\n", c.Repo, c.Branch, c.fixPrefix())
	fmt.Fprintf(&b, "- Your thread id is in `%s`; the reviewer's is in `%s` (none yet: make it, as the brief says)\n",
		filepath.Join(c.State, "coordinator"), filepath.Join(c.State, "reviewer"))
	if r.Issue != "" {
		fmt.Fprintf(&b, "- Issue: %s\n", r.Issue)
	}
	fmt.Fprintf(&b, "- Log: %s\n", r.Log)
	if r.Green {
		if c.Release {
			b.WriteString("- The issue is closed and the tip release of this commit has started.\n")
		} else {
			b.WriteString("- The issue is closed.\n")
		}
		return b.String()
	}
	fmt.Fprintf(&b, "- Failing: %s\n", strings.Join(r.Failing, ", "))
	if lines := failingLines(r.Log); lines != "" {
		b.WriteString("\n```\n" + lines + "\n```\n\n")
	}
	switch {
	case r.Since == "":
		b.WriteString("- No green sweep is known to count merges from.\n")
	case len(r.Merged) == 0:
		fmt.Fprintf(&b, "- Nothing merged since the last green sweep (%s).\n", short(r.Since))
	default:
		fmt.Fprintf(&b, "- Merged since the last green sweep (%s):\n%s\n", short(r.Since), indent(r.Merged))
	}
	fmt.Fprintf(&b, "- Fixes merged since the last green sweep: %d of at most %d.", r.Fixes, c.MaxFixes)
	if r.Fixes >= c.MaxFixes {
		b.WriteString(" That is the limit: start no other fix; stop and tell the user, as the brief says.")
	}
	b.WriteString("\n")
	return b.String()
}

func failingLines(log string) string {
	b, err := os.ReadFile(log)
	if err != nil {
		return ""
	}
	_, lines := failures(b)
	return strings.Join(lines, "\n")
}

func indent(items []string) string {
	return "  " + strings.Join(items, "\n  ")
}

// comment adds a comment to the open red issue, if there is one.
func (s *sweeper) comment(ctx context.Context, body string) {
	num, url, err := s.issue(ctx)
	if err != nil || num == "" {
		return
	}
	if _, err := s.x.out(ctx, "", body, "gh", "issue", "comment", num, "--repo", s.cfg.Issues, "--body-file", "-"); err != nil {
		s.logf("commenting on %s: %v", url, err)
	}
}

// ensureCoordinator makes the coordinator when there is none (at install), so that it is
// pinned and findable before the first red sweep.
func (s *sweeper) ensureCoordinator(ctx context.Context) error {
	l, err := lock(s.cfg)
	if err != nil {
		return err
	}
	defer l.Close()
	st, err := loadState(s.cfg)
	if err != nil {
		return err
	}
	if st.Coordinator != nil {
		alive, err := s.alive(ctx, st.Coordinator.ID)
		if err != nil || alive {
			return err
		}
	}
	c := s.cfg
	hello := fmt.Sprintf("You are made now, by `sweep install`, as the sweep's coordinator for `%s` in %s. Nothing is red. Read your brief: `git fetch --quiet origin && git show origin/%s:%s`. Do what it says for the first time, then end.\n\n- Your thread id is in `%s`; the reviewer's goes in `%s`\n",
		c.Branch, c.Repo, c.Branch, coordinatorBrief, filepath.Join(c.State, "coordinator"), filepath.Join(c.State, "reviewer"))
	th, err := s.startCoordinator(ctx, hello)
	if err != nil {
		return err
	}
	st.Coordinator = th
	fmt.Fprintf(s.out, "coordinator %q: %s\n", c.coordinatorTitle(), th.ID)
	return st.save(c)
}
