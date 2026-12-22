package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type sweeper struct {
	cfg *config
	x   runner
	out io.Writer
	now func() time.Time
}

func (s *sweeper) logf(format string, args ...any) {
	fmt.Fprintf(s.out, "%s %s\n", s.clock().UTC().Format(time.RFC3339), fmt.Sprintf(format, args...))
}

func (s *sweeper) clock() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

func (s *sweeper) git(ctx context.Context, args ...string) (string, error) {
	return s.x.out(ctx, s.cfg.Work, "", "git", args...)
}

// tick sweeps the branch's newest commit when it is due (or always, with force), then sees
// to the tip release of the newest green one and tells the coordinator of the sweep if it
// has not been told.
func (s *sweeper) tick(ctx context.Context, force bool) error {
	l, err := lock(s.cfg)
	if err != nil {
		return err
	}
	defer l.Close()
	st, err := loadState(s.cfg)
	if err != nil {
		return err
	}
	head, err := s.fetch(ctx)
	if err != nil {
		return err
	}
	if force || due(st.Last, head, s.clock(), s.cfg.Gap) {
		r, err := s.sweep(ctx, head)
		if err != nil {
			return err
		}
		if err := s.report(ctx, st, r); err != nil {
			s.logf("reporting the sweep of %s: %v", short(head), err)
		}
		st.Last = r
		if err := st.save(s.cfg); err != nil {
			return err
		}
	}
	if s.cfg.Release {
		st.adoptRelease()
		if err := s.tendRelease(ctx, st); err != nil {
			s.logf("the tip release of %s (looked at again next tick): %v", short(st.Release.SHA), err)
		}
	}
	if s.cfg.Agents {
		if err := s.tell(ctx, st); err != nil {
			s.logf("telling the coordinator (tried again next tick): %v", err)
		}
	}
	return st.save(s.cfg)
}

// due says whether head is to be swept now, last being the latest sweep: head is new, and
// either the latest sweep was red (a fix is swept as soon as it merges) or gap has passed
// since it began (main moving often is swept once per gap, every merge since at once).
func due(last *result, head string, now time.Time, gap time.Duration) bool {
	switch {
	case last == nil:
		return true
	case last.SHA == head:
		return false
	case !last.Green:
		return true
	default:
		return !now.Before(last.At.Add(gap))
	}
}

// fetch makes the clone if there is none and brings the branch, and main (what the
// check's commit and scope checks compare with), up to date. It returns the branch's head.
func (s *sweeper) fetch(ctx context.Context) (string, error) {
	if _, err := os.Stat(filepath.Join(s.cfg.Work, ".git")); err != nil {
		if err := os.MkdirAll(filepath.Dir(s.cfg.Work), 0o755); err != nil {
			return "", err
		}
		// Blobs come as a checkout needs them: the history is what the sweep reads.
		if _, err := s.x.out(ctx, "", "", "git", "clone", "--quiet", "--filter=blob:none", "--no-checkout", s.cfg.Remote, s.cfg.Work); err != nil {
			return "", err
		}
	}
	refs := []string{"+refs/heads/main:refs/remotes/origin/main"}
	if s.cfg.Branch != "main" {
		refs = append(refs, fmt.Sprintf("+refs/heads/%s:refs/remotes/origin/%s", s.cfg.Branch, s.cfg.Branch))
	}
	if _, err := s.git(ctx, append([]string{"fetch", "--quiet", "--prune", "origin"}, refs...)...); err != nil {
		return "", err
	}
	return s.git(ctx, "rev-parse", "refs/remotes/origin/"+s.cfg.Branch)
}

// sweep runs the whole check on sha in the clone, clean at that commit: every phase
// (CHECK_ALL), no cached test result (-count=1), through make check's slots like any
// other check. Its output is a log of its own; the oldest logs beyond Keep go.
func (s *sweeper) sweep(ctx context.Context, sha string) (*result, error) {
	// A sweep stopped in the middle of a checkout leaves git's lock behind. Only the sweep
	// uses the clone, and it holds the target's lock, so a lock found here is stale.
	_ = os.Remove(filepath.Join(s.cfg.Work, ".git", "index.lock"))
	if _, err := s.git(ctx, "checkout", "--quiet", "--detach", "--force", sha); err != nil {
		return nil, err
	}
	if _, err := s.git(ctx, "clean", "-ffdxq"); err != nil {
		return nil, err
	}
	tree, err := s.git(ctx, "rev-parse", sha+"^{tree}")
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(s.cfg.Logs, 0o755); err != nil {
		return nil, err
	}
	began := s.clock()
	logPath := filepath.Join(s.cfg.Logs, began.UTC().Format("20060102T150405Z")+"-"+short(sha)+".log")
	f, err := os.Create(logPath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	fmt.Fprintf(f, "sweep of %s (%s), tree %s, in %s\n\n", sha, s.cfg.Branch, tree, s.cfg.Work)
	s.logf("sweeping %s, log %s", short(sha), logPath)
	s.post(ctx, sha, "pending", "sweeping since "+began.UTC().Format("15:04 UTC")+" · tree "+short(tree), s.docURL())

	env := []string{"CHECK_ALL=1", "GOFLAGS=-count=1"}
	green, err := s.x.check(ctx, s.cfg.Work, env, f, s.cfg.Limit)
	if err != nil {
		return nil, err
	}
	took := s.clock().Sub(began).Round(time.Second)
	fmt.Fprintf(f, "\nsweep: %s after %s\n", map[bool]string{true: "green", false: "red"}[green], took)
	r := &result{SHA: sha, Tree: tree, Green: green, At: began.UTC(), Took: took.String(), Log: logPath}
	if !green {
		b, _ := os.ReadFile(logPath)
		r.Failing, _ = failures(b)
		if len(r.Failing) == 0 {
			r.Failing = []string{"no failing test named; see the log"}
		}
	}
	s.logf("%s is %s after %s", short(sha), map[bool]string{true: "green", false: "red"}[green], took)
	s.prune()
	return r, nil
}

// prune keeps the newest Keep logs.
func (s *sweeper) prune() {
	logs, _ := filepath.Glob(filepath.Join(s.cfg.Logs, "*.log"))
	sort.Strings(logs) // named by when they began
	for len(logs) > s.cfg.Keep {
		_ = os.Remove(logs[0])
		logs = logs[1:]
	}
}

func (s *sweeper) docURL() string {
	return "https://github.com/" + s.cfg.Repo + "/blob/main/docs/notes/local-sweep.md"
}

func (s *sweeper) post(ctx context.Context, sha, state, desc, url string) {
	if _, err := s.x.out(ctx, "", "", "gh", "api", "--silent", "-X", "POST", "repos/"+s.cfg.Repo+"/statuses/"+sha,
		"-f", "state="+state, "-f", "context="+s.cfg.Context, "-f", "description="+desc, "-f", "target_url="+url); err != nil {
		s.logf("posting the %s status on %s: %v", state, short(sha), err)
	}
}

// show is `sweep status`: where everything is, the last sweep, the newest green commit's
// tip release and the coordinator.
func (s *sweeper) show() error {
	st, err := loadState(s.cfg)
	if err != nil {
		return err
	}
	w := s.out
	fmt.Fprintf(w, "target   %s (%s, issues in %s)\n", s.cfg.target(), s.cfg.Branch, s.cfg.Issues)
	fmt.Fprintf(w, "state    %s\nclone    %s\nlogs     %s\n", s.cfg.stateFile(), s.cfg.Work, s.cfg.Logs)
	if st.Last == nil {
		fmt.Fprintln(w, "last     none")
	} else {
		l := st.Last
		fmt.Fprintf(w, "last     %s %s at %s, took %s\n         %s\n", short(l.SHA), map[bool]string{true: "green", false: "red"}[l.Green], l.At.Local().Format(time.DateTime), l.Took, l.Log)
		if len(l.Failing) > 0 {
			fmt.Fprintf(w, "failing  %s\n", strings.Join(l.Failing, ", "))
		}
	}
	if st.Green != "" {
		fmt.Fprintf(w, "green    %s\n", short(st.Green))
	}
	if st.Release != nil {
		fmt.Fprintf(w, "release  %s %s\n", short(st.Release.SHA), st.Release.describe())
	}
	if st.Coordinator != nil {
		fmt.Fprintf(w, "coord    %q %s (told of %s)\n", s.cfg.coordinatorTitle(), st.Coordinator.ID, short(st.Told))
	}
	return nil
}
