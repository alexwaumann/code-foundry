package main

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The tip release of the newest green commit (docs/notes/local-sweep.md). A green sweep
// starts release.yml, and each tick after that looks at its run until it has ended. A run
// that no GitHub runner took is started again, as a new attempt of the same run, so that
// one commit has one release. A run that failed in its own steps is not.

// releaseWaits is how long after a start came to nothing the next one follows; when they
// are used up, the release is given up.
var releaseWaits = []time.Duration{30 * time.Minute, time.Hour, 2 * time.Hour}

// busyWait is how long a start is put off while another release runs or waits: GitHub
// keeps one pending job in the workflow's concurrency group, and one more start could cancel it.
const busyWait = 10 * time.Minute

type release struct {
	SHA    string    `json:"sha"`
	At     time.Time `json:"at"`     // the first start; the run was created after it
	Tried  time.Time `json:"tried"`  // the latest start
	Starts int       `json:"starts"` // starts asked for, also those that failed
	// Run is the workflow run, 0 when gh did not name it: it is then looked for.
	Run  int64     `json:"run,omitempty"`
	URL  string    `json:"url,omitempty"`
	Next time.Time `json:"next,omitzero"` // nothing is looked at or started before
	Done bool      `json:"done,omitempty"`
	Tag  string    `json:"tag,omitempty"`  // the commit's release tag
	Note string    `json:"note,omitempty"` // how it stands, for the log and `sweep status`
}

// workflowRun is a run of release.yml as GitHub's REST API gives it.
type workflowRun struct {
	ID         int64     `json:"id"`
	Status     string    `json:"status"`
	Conclusion string    `json:"conclusion"`
	Created    time.Time `json:"created_at"`
	Updated    time.Time `json:"updated_at"`
	URL        string    `json:"html_url"`
}

// wantRelease makes sha the commit whose release is seen to. A commit swept green again
// keeps the release it has, unless that one ended with nothing published.
func (st *state) wantRelease(sha string) {
	if r := st.Release; r != nil && r.SHA == sha && (!r.Done || r.Tag != "") {
		return
	}
	st.Release = &release{SHA: sha}
}

// adoptRelease takes on the release that a sweep from before releases were kept in the
// state started when its last sweep ended green.
func (st *state) adoptRelease() {
	l := st.Last
	if st.Release != nil || l == nil || !l.Green {
		return
	}
	took, _ := time.ParseDuration(l.Took)
	at := l.At.Add(took)
	st.Release = &release{SHA: l.SHA, At: at, Tried: at, Starts: 1}
}

// tendRelease starts the newest green commit's tip release, or looks at how its run
// stands: one gh call while it runs, none between a lost run and the next start, and none
// once it is done.
func (s *sweeper) tendRelease(ctx context.Context, st *state) error {
	r := st.Release
	if r == nil || r.Done || s.clock().Before(r.Next) {
		return nil
	}
	r.Next = time.Time{}
	if r.Starts == 0 {
		return s.startRelease(ctx, st)
	}
	run, err := s.releaseRun(ctx, r)
	switch {
	case err != nil:
		return err
	case run == nil:
		return s.restartRelease(ctx, st, r.Tried, "it could not be started")
	case run.Status != "completed":
		s.note(r, r.started())
		return nil
	case run.Conclusion == "success":
		tag, err := s.tagOf(ctx, r.SHA)
		if err != nil {
			return err
		}
		if tag == "" {
			s.done(r, "its run ended with nothing published for this commit")
			return nil
		}
		r.Tag = tag
		s.done(r, "published as "+tag)
		return nil
	case run.Conclusion == "failure":
		lost, err := s.noRunner(ctx, run.ID)
		if err != nil {
			return err
		}
		if !lost {
			s.done(r, "failed in its own steps; not started again")
			return nil
		}
		since := run.Updated
		if r.Tried.After(since) { // the latest start failed
			since = r.Tried
		}
		return s.restartRelease(ctx, st, since, "no GitHub runner took it")
	default:
		// Cancelled: by a person, or by a newer release in the workflow's queue.
		s.done(r, fmt.Sprintf("its run ended %s; not started again", strings.ReplaceAll(run.Conclusion, "_", " ")))
		return nil
	}
}

// restartRelease starts a release that came to nothing at since again when its wait is
// over, or gives it up after the last start.
func (s *sweeper) restartRelease(ctx context.Context, st *state, since time.Time, why string) error {
	r := st.Release
	if r.Starts > len(releaseWaits) {
		s.done(r, fmt.Sprintf("%s; given up after %d starts", why, r.Starts))
		return nil
	}
	if next := since.Add(releaseWaits[r.Starts-1]); s.clock().Before(next) {
		r.Next = next
		s.note(r, fmt.Sprintf("%s (start %d of %d)", why, r.Starts, len(releaseWaits)+1))
		return nil
	}
	runs, err := s.releaseRuns(ctx)
	if err != nil {
		return err
	}
	for _, other := range runs {
		if other.ID != r.Run && other.Status != "completed" {
			r.Next = s.clock().Add(busyWait)
			s.note(r, fmt.Sprintf("%s (start %d of %d); another release is under way", why, r.Starts, len(releaseWaits)+1))
			return nil
		}
	}
	return s.startRelease(ctx, st)
}

// startRelease starts the release, unless the commit is tagged already. The start is saved
// before it is asked for, so that one whose outcome was lost is looked for, not repeated.
func (s *sweeper) startRelease(ctx context.Context, st *state) error {
	r := st.Release
	tag, err := s.tagOf(ctx, r.SHA)
	if err != nil {
		return err
	}
	if tag != "" {
		r.Tag = tag
		s.done(r, "the commit is tagged "+tag+" already; not started")
		return nil
	}
	r.Starts++
	r.Tried = s.clock().UTC()
	if r.At.IsZero() {
		r.At = r.Tried
	}
	if err := st.save(s.cfg); err != nil {
		return err
	}
	if r.Run != 0 {
		// The whole run, not only its failed job: pick decides again whether the commit may
		// still be tagged.
		if _, err := s.x.out(ctx, "", "", "gh", "run", "rerun", strconv.FormatInt(r.Run, 10), "--repo", s.cfg.Repo); err != nil {
			return err
		}
	} else {
		out, err := s.x.out(ctx, "", "", "gh", "workflow", "run", "release.yml", "--repo", s.cfg.Repo, "--ref", "main",
			"-f", "channel=tip", "-f", "commit="+r.SHA)
		if err != nil {
			return err
		}
		if m := runURL.FindStringSubmatch(out); m != nil {
			r.Run, _ = strconv.ParseInt(m[1], 10, 64)
			r.URL = m[0]
		}
	}
	s.note(r, r.started())
	return nil
}

var runURL = regexp.MustCompile(`https://\S+/actions/runs/([0-9]+)`)

func (r *release) started() string {
	return fmt.Sprintf("started (start %d of %d)", r.Starts, len(releaseWaits)+1)
}

// releaseRun is the release's run as it stands. Without its id, it is the first run
// created since the release was asked for (a minute's grace for the two clocks), or nil.
func (s *sweeper) releaseRun(ctx context.Context, r *release) (*workflowRun, error) {
	if r.Run != 0 {
		var run workflowRun
		if err := s.ghGet(ctx, "actions/runs/"+strconv.FormatInt(r.Run, 10), &run); err != nil {
			return nil, err
		}
		return &run, nil
	}
	runs, err := s.releaseRuns(ctx)
	if err != nil {
		return nil, err
	}
	var first *workflowRun
	for i, run := range runs {
		if !run.Created.Before(r.At.Add(-time.Minute)) && (first == nil || run.Created.Before(first.Created)) {
			first = &runs[i]
		}
	}
	if first != nil {
		r.Run, r.URL = first.ID, first.URL
	}
	return first, nil
}

// releaseRuns are the newest runs of the release workflow.
func (s *sweeper) releaseRuns(ctx context.Context) ([]workflowRun, error) {
	var list struct {
		Runs []workflowRun `json:"workflow_runs"`
	}
	err := s.ghGet(ctx, "actions/workflows/release.yml/runs?event=workflow_dispatch&per_page=30", &list)
	return list.Runs, err
}

// noRunner says whether a red run is red only because GitHub had no runner for it: none of
// its red jobs ran a step (docs/notes/sweep-retry.md).
func (s *sweeper) noRunner(ctx context.Context, run int64) (bool, error) {
	var list struct {
		Jobs []struct {
			Conclusion string            `json:"conclusion"`
			Steps      []json.RawMessage `json:"steps"`
		} `json:"jobs"`
	}
	if err := s.ghGet(ctx, fmt.Sprintf("actions/runs/%d/jobs?per_page=100", run), &list); err != nil {
		return false, err
	}
	lost := false
	for _, j := range list.Jobs {
		if j.Conclusion == "success" || j.Conclusion == "skipped" {
			continue
		}
		if len(j.Steps) > 0 {
			return false, nil
		}
		lost = true
	}
	return lost, nil
}

// tagOf is the release tag on sha at the remote, or none.
func (s *sweeper) tagOf(ctx context.Context, sha string) (string, error) {
	out, err := s.git(ctx, "ls-remote", "--tags", "origin")
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(out, "\n") {
		at, ref, _ := strings.Cut(line, "\t")
		tag := strings.TrimSuffix(strings.TrimPrefix(ref, "refs/tags/"), "^{}")
		if at == sha && strings.HasPrefix(tag, "v") {
			return tag, nil
		}
	}
	return "", nil
}

func (s *sweeper) ghGet(ctx context.Context, path string, into any) error {
	out, err := s.x.out(ctx, "", "", "gh", "api", "repos/"+s.cfg.Repo+"/"+path)
	if err != nil {
		return err
	}
	if err := json.Unmarshal([]byte(out), into); err != nil {
		return fmt.Errorf("gh api %s: %w", path, err)
	}
	return nil
}

// note keeps how the release stands, and logs it when that changed.
func (s *sweeper) note(r *release, text string) {
	if text == r.Note {
		return
	}
	r.Note = text
	s.logf("the tip release of %s: %s", short(r.SHA), r.describe())
}

func (s *sweeper) done(r *release, text string) {
	r.Done = true
	s.note(r, text)
}

func (r *release) describe() string {
	text := r.Note
	if text == "" {
		text = "not looked at yet"
	}
	if !r.Next.IsZero() {
		text += ", next look at " + r.Next.Local().Format(time.DateTime)
	}
	if r.URL != "" {
		text += " " + r.URL
	}
	return text
}
