package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	runJobs    = `{"jobs":[{"name":"pick","conclusion":"success","steps":[{},{}]},{"name":"release","conclusion":%q,"steps":[%s]}]}`
	dispatch   = "gh workflow run release.yml --repo o/r --ref main -f channel=tip -f commit="
	rerun      = "gh run rerun 7 --repo o/r"
	getRun     = "gh api repos/o/r/actions/runs/7"
	getJobs    = "gh api repos/o/r/actions/runs/7/jobs"
	listRuns   = "gh api repos/o/r/actions/workflows/release.yml/runs"
	listTags   = "git ls-remote --tags origin"
	runPage    = "https://github.com/o/r/actions/runs/7"
	greenSHA   = "aaaaaaaaaaaa"
	greenSHA2  = "bbbbbbbbbbbb"
	taggedTips = "111\trefs/tags/v1.0.0-tip.3\n" + greenSHA + "\trefs/tags/v1.0.0-tip.3^{}"
)

var noRunnerJobs, failedJobs = fmt.Sprintf(runJobs, "cancelled", ""), fmt.Sprintf(runJobs, "failure", "{},{}")

// releaseRig is a sweep target whose clock and GitHub the test moves.
type releaseRig struct {
	t   *testing.T
	s   *sweeper
	gh  *fakeRunner
	now time.Time
	log bytes.Buffer
}

func newReleaseRig(t *testing.T) *releaseRig {
	rig := &releaseRig{t: t, now: time.Date(2026, 12, 21, 19, 0, 0, 0, time.UTC)}
	c := defaults()
	c.Repo, c.Issues, c.Agents = "o/r", "o/r", false
	c.State, c.Work, c.Logs = t.TempDir(), filepath.Join(t.TempDir(), "clone"), t.TempDir()
	rig.gh = &fakeRunner{answers: map[string]fakeAnswer{
		"git rev-parse refs/remotes/origin/main": {out: greenSHA},
		"gh workflow run release.yml":            {out: runPage},
		listRuns:                                 {out: `{"workflow_runs":[]}`},
	}}
	rig.s = &sweeper{cfg: c, x: rig.gh, out: &rig.log, now: func() time.Time { return rig.now }}
	return rig
}

func (r *releaseRig) answer(call, out string) { r.gh.answers[call] = fakeAnswer{out: out} }

// run is how the release's run stands, last changed now.
func (r *releaseRig) run(status, conclusion string) {
	r.answer(getRun, r.runJSON(7, status, conclusion))
}

func (r *releaseRig) runJSON(id int, status, conclusion string) string {
	at := r.now.Format(time.RFC3339)
	return fmt.Sprintf(`{"id":%d,"status":%q,"conclusion":%q,"created_at":%q,"updated_at":%q,"html_url":%q}`, id, status, conclusion, at, at, runPage)
}

// tick moves the clock and ticks, and returns the calls the tick made besides reading the
// branch.
func (r *releaseRig) tick(after time.Duration) []string {
	r.t.Helper()
	r.now = r.now.Add(after)
	r.gh.calls = nil
	if err := r.s.tick(context.Background(), false); err != nil {
		r.t.Fatal(err)
	}
	var calls []string
	for _, c := range r.gh.calls {
		if !strings.HasPrefix(c, "git clone") && !strings.HasPrefix(c, "git fetch") && !strings.HasPrefix(c, "git rev-parse refs/") {
			calls = append(calls, c)
		}
	}
	return calls
}

func (r *releaseRig) status() string {
	r.t.Helper()
	var b bytes.Buffer
	s := *r.s
	s.out = &b
	if err := s.show(); err != nil {
		r.t.Fatal(err)
	}
	for _, line := range strings.Split(b.String(), "\n") {
		if strings.HasPrefix(line, "release ") {
			return line
		}
	}
	return ""
}

func (r *releaseRig) wantStatus(want string) {
	r.t.Helper()
	if got := r.status(); !strings.Contains(got, want) {
		r.t.Errorf("status = %q, want %q in it\nlog:\n%s", got, want, r.log.String())
	}
}

func starts(calls []string) int {
	n := 0
	for _, c := range calls {
		if strings.HasPrefix(c, "gh workflow run") || strings.HasPrefix(c, "gh run rerun") {
			n++
		}
	}
	return n
}

func has(calls []string, prefix string) bool {
	return (&fakeRunner{calls: calls}).called(prefix)
}

func TestReleaseNoRunnerIsStartedAgain(t *testing.T) {
	r := newReleaseRig(t)
	if calls := r.tick(0); !has(calls, dispatch+greenSHA) || starts(calls) != 1 {
		t.Fatalf("a green sweep starts its release once: %q", calls)
	}
	r.run("in_progress", "")
	if calls := r.tick(2 * time.Minute); len(calls) != 1 || !has(calls, getRun) {
		t.Errorf("one call while the run goes on: %q", calls)
	}
	r.wantStatus("started (start 1 of 4) " + runPage)

	r.answer(getJobs, noRunnerJobs)
	for i, wait := range []time.Duration{30 * time.Minute, time.Hour, 2 * time.Hour} {
		r.run("completed", "failure")
		if n := starts(r.tick(0)); n != 0 {
			t.Fatalf("lost run %d is started again before its wait", i+1)
		}
		r.wantStatus(fmt.Sprintf("no GitHub runner took it (start %d of 4), next look at ", i+1))
		if calls := r.tick(wait - time.Second); len(calls) != 0 {
			t.Errorf("no call while waiting: %q", calls)
		}
		if calls := r.tick(time.Second); !has(calls, rerun) || starts(calls) != 1 {
			t.Fatalf("lost run %d is not started again after %s: %q", i+1, wait, calls)
		}
		r.wantStatus(fmt.Sprintf("started (start %d of 4)", i+2))
		r.run("in_progress", "")
		if n := starts(r.tick(2 * time.Minute)); n != 0 {
			t.Fatal("a run that goes on is started again")
		}
	}
	r.run("completed", "failure")
	r.tick(2 * time.Minute)
	r.wantStatus("no GitHub runner took it; given up after 4 starts")
	if calls := r.tick(24 * time.Hour); len(calls) != 0 {
		t.Errorf("a release given up is looked at: %q", calls)
	}
	if !strings.Contains(r.log.String(), "given up after 4 starts") {
		t.Errorf("the log does not say it was given up:\n%s", r.log.String())
	}
}

func TestReleaseEnds(t *testing.T) {
	tests := []struct {
		name, conclusion, jobs, tags string
		want                         string
	}{
		{name: "published", conclusion: "success", tags: taggedTips, want: "published as v1.0.0-tip.3"},
		{name: "skipped by the workflow", conclusion: "success", want: "nothing published for this commit"},
		{name: "failed in its own steps", conclusion: "failure", jobs: failedJobs, want: "failed in its own steps; not started again"},
		// GitHub also gives a job cancelled in the queue no steps; the run then ends cancelled.
		{name: "cancelled", conclusion: "cancelled", jobs: noRunnerJobs, want: "its run ended cancelled; not started again"},
		{name: "timed out", conclusion: "timed_out", want: "its run ended timed out; not started again"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newReleaseRig(t)
			r.tick(0)
			r.run("completed", tt.conclusion)
			r.answer(getJobs, tt.jobs)
			r.answer(listTags, tt.tags)
			r.tick(10 * time.Minute)
			r.wantStatus(tt.want)
			if calls := r.tick(24 * time.Hour); len(calls) != 0 {
				t.Errorf("a release that ended is looked at: %q", calls)
			}
		})
	}
}

func TestReleaseOncePerCommit(t *testing.T) {
	t.Run("a lost run whose commit was released meanwhile", func(t *testing.T) {
		r := newReleaseRig(t)
		r.tick(0)
		r.run("completed", "failure")
		r.answer(getJobs, noRunnerJobs)
		r.tick(2 * time.Minute)
		r.answer(listTags, taggedTips)
		if n := starts(r.tick(time.Hour)); n != 0 {
			t.Error("a tagged commit is released again")
		}
		r.wantStatus("tagged v1.0.0-tip.3 already; not started")
	})
	t.Run("the commit swept green again", func(t *testing.T) {
		r := newReleaseRig(t)
		r.tick(0)
		r.run("in_progress", "")
		r.gh.calls = nil
		if err := r.s.tick(context.Background(), true); err != nil {
			t.Fatal(err)
		}
		if n := starts(r.gh.calls); n != 0 {
			t.Errorf("a second release of the commit: %q", r.gh.calls)
		}
	})
	t.Run("a start whose answer was lost", func(t *testing.T) {
		r := newReleaseRig(t)
		r.gh.answers["gh workflow run release.yml"] = fakeAnswer{err: errors.New("timeout")}
		r.tick(0)
		// An earlier run is not taken for this one.
		old := strings.Replace(r.runJSON(3, "completed", "success"), "T19", "T17", 2)
		r.now = r.now.Add(2 * time.Second)
		r.answer(listRuns, `{"workflow_runs":[`+r.runJSON(7, "in_progress", "")+`,`+old+`]}`)
		if n := starts(r.tick(2 * time.Minute)); n != 0 {
			t.Error("a start that went through is repeated")
		}
		r.wantStatus("started (start 1 of 4) " + runPage)
		r.run("completed", "success")
		r.answer(listTags, taggedTips)
		r.tick(2 * time.Minute)
		r.wantStatus("published as v1.0.0-tip.3")
	})
	t.Run("a start that failed", func(t *testing.T) {
		r := newReleaseRig(t)
		r.gh.answers["gh workflow run release.yml"] = fakeAnswer{err: errors.New("HTTP 500")}
		r.tick(0)
		if n := starts(r.tick(2 * time.Minute)); n != 0 {
			t.Error("started again before its wait")
		}
		r.wantStatus("it could not be started (start 1 of 4)")
		r.answer("gh workflow run release.yml", runPage)
		if n := starts(r.tick(30 * time.Minute)); n != 1 {
			t.Errorf("%d starts after the wait, want 1", n)
		}
	})
	t.Run("another release is under way", func(t *testing.T) {
		r := newReleaseRig(t)
		r.tick(0)
		r.run("completed", "failure")
		r.answer(getJobs, noRunnerJobs)
		r.answer(listRuns, `{"workflow_runs":[`+r.runJSON(8, "queued", "")+`]}`)
		if n := starts(r.tick(time.Hour)); n != 0 {
			t.Error("started into the queue of another release")
		}
		r.wantStatus("another release is under way")
		r.answer(listRuns, `{"workflow_runs":[`+r.runJSON(8, "completed", "success")+`]}`)
		if n := starts(r.tick(busyWait)); n != 1 {
			t.Errorf("%d starts once the other ended, want 1", n)
		}
	})
}

func TestReleaseOfANewerGreenCommitReplacesTheOld(t *testing.T) {
	r := newReleaseRig(t)
	r.tick(0)
	r.run("completed", "failure")
	r.answer(getJobs, noRunnerJobs)
	r.tick(2 * time.Minute)
	r.answer("git rev-parse refs/remotes/origin/main", greenSHA2)
	r.answer("gh workflow run release.yml", "https://github.com/o/r/actions/runs/9")
	if calls := r.tick(2 * time.Hour); !has(calls, dispatch+greenSHA2) || starts(calls) != 1 {
		t.Errorf("want only the newer commit's release: %q", calls)
	}
	r.wantStatus(short(greenSHA2) + " started (start 1 of 4)")
}

// The state of the version installed before releases were kept: its last green sweep's
// release is found and seen to.
func TestReleaseStateOfTheVersionBefore(t *testing.T) {
	r := newReleaseRig(t)
	old := `{
  "last": {"sha": "` + greenSHA + `", "tree": "2dab9cb28", "green": true, "at": "2026-12-21T18:57:43.475981Z", "took": "2m15s", "log": "/l.log"},
  "green": "` + greenSHA + `",
  "told": "` + greenSHA + `",
  "coordinator": {"id": "mcp:c1"}
}`
	if err := os.WriteFile(r.s.cfg.stateFile(), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	r.answer(listRuns, `{"workflow_runs":[`+r.runJSON(7, "completed", "failure")+`]}`)
	r.answer(getJobs, noRunnerJobs)
	if calls := r.tick(5 * time.Hour); !has(calls, rerun) || starts(calls) != 1 {
		t.Errorf("the lost release is not started again: %q", calls)
	}
	r.wantStatus("started (start 2 of 4) " + runPage)
	st, err := loadState(r.s.cfg)
	if err != nil || st.Coordinator == nil || st.Coordinator.ID != "mcp:c1" || st.Green != greenSHA {
		t.Errorf("the rest of the state is not kept: %+v, %v", st, err)
	}
}
