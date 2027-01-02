package plugin

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// checksFacts is one thread with one pull request, whose checks are what the test says.
type checksFacts struct {
	list    CheckList
	err     error
	fetches int
}

func (*checksFacts) Thread(id string) (ThreadFacts, bool) {
	return ThreadFacts{ID: id, PullRequests: []PullRequestRef{{Slug: "o/r", Number: 1}}}, true
}
func (*checksFacts) Project(string) (ProjectFacts, bool) { return ProjectFacts{}, false }
func (*checksFacts) Workspace(string) (WorkspaceFacts, bool) {
	return WorkspaceFacts{}, false
}
func (*checksFacts) Checkout(string) (string, string, string) { return "", "", "" }
func (f *checksFacts) PullRequestChecks(context.Context, string, int) (CheckList, error) {
	f.fetches++
	return f.list, f.err
}

// checksEnv runs in a synctest bubble: nothing but the conditions and the events of a manager.
type checksEnv struct {
	t     *testing.T
	m     *Manager
	facts *checksFacts
	sub   *bus.Subscription[Event]
}

func newChecksEnv(t *testing.T) *checksEnv {
	b, facts := bus.New(), &checksFacts{}
	e := &checksEnv{t: t, facts: facts, sub: bus.Subscribe[Event](b, 64),
		m: &Manager{opts: Options{Bus: b, Facts: facts, Now: time.Now}, log: slog.New(slog.DiscardHandler)}}
	t.Cleanup(e.sub.Close)
	return e
}

// eval is a clause's verdict in the thread, after the fetch it may start.
func (e *checksEnv) eval(src string) availability {
	e.t.Helper()
	p, err := CompilePredicate(src)
	if err != nil {
		e.t.Fatal(err)
	}
	a := e.m.evalPredicate(p, command.Context{ActiveThreadID: "s-1"})
	synctest.Wait()
	return a
}

// told is how often clients were told to ask again since the last call.
func (e *checksEnv) told() (n int) {
	synctest.Wait()
	for {
		select {
		case <-e.sub.C():
			n++
		default:
			return n
		}
	}
}

func (e *checksEnv) push(head string) {
	e.m.InvalidatePullRequestChecks("o/r", 1, head)
	synctest.Wait()
}

// RecheckSurface rechecks every instance now, and returns the phase of one.
func (m *Manager) RecheckSurface(key string) SurfacePhase {
	m.surf.recheck()
	in := m.surf.lookup(key)
	in.mu.Lock()
	defer in.mu.Unlock()
	return in.state.Phase
}

var errOffline = errors.New("could not reach GitHub:\n  offline")

func checksOf(head string, conclusions ...string) CheckList {
	l := CheckList{Head: head}
	for _, c := range conclusions {
		l.Runs = append(l.Runs, CheckRun{Name: "job-" + strings.ToLower(c), App: "github-actions", Conclusion: c})
	}
	return l
}

func truncated(l CheckList) CheckList { l.Truncated = true; return l }

func stale(l CheckList) CheckList { l.Failure = errOffline.Error(); return l }

// A check that was seen counts, whatever else is missing. One that was not seen is absent
// only from a complete list of the commit that the pull request has.
func TestChecksCompleteness(t *testing.T) {
	const (
		yes, no, unknown = "yes", "no", "unknown"
	)
	passed := checksOf("c1", "success", "skipped")
	states := []struct {
		name string
		make func(e *checksEnv)
		why  string // of what is unknown
	}{
		{"complete", func(e *checksEnv) { e.facts.list = passed; e.eval("pr.checks") }, ""},
		{"truncated", func(e *checksEnv) { e.facts.list = truncated(passed); e.eval("pr.checks") },
			"needs all of a pull request's checks, and only 2 could be listed"},
		{"failed refresh, older copy", func(e *checksEnv) {
			e.facts.list = passed
			e.eval("pr.checks")
			e.facts.list = stale(passed)
			e.push("")
		}, "could not be read: could not reach GitHub: offline"},
		{"failed refresh, no copy", func(e *checksEnv) {
			e.facts.list = passed
			e.eval("pr.checks")
			e.facts.err = errOffline
			e.push("")
		}, "could not be read: could not reach GitHub: offline"},
		{"changed head, not read", func(e *checksEnv) {
			e.facts.list = passed
			e.eval("pr.checks")
			e.m.checks.entries["o/r#1"].fetching = true // its answer is on the way
			e.push("c2")
		}, "waits on the checks of a pull request's new commit"},
		{"failed first fetch", func(e *checksEnv) { e.facts.err = errOffline; e.eval("pr.checks") },
			"could not be read: could not reach GitHub: offline"},
	}
	for _, tt := range []struct {
		src string
		// want in the states where the list is complete, partial, and not there.
		complete, partial, none string
	}{
		{`pr.checks`, yes, yes, unknown},
		{`!pr.checks`, no, no, unknown},
		{`"job-success" in pr.checks.name`, yes, yes, unknown},
		{`"deploy" in pr.checks.name`, no, unknown, unknown},
		{`!("deploy" in pr.checks.name)`, yes, unknown, unknown},
		{`pr.checks.name == "job-success"`, yes, yes, unknown},
		{`pr.checks.name != "deploy"`, yes, unknown, unknown},
		{`pr.checks.name =~ /^job-sk/`, yes, yes, unknown},
		{`pr.checks.name =~ /^dep/`, no, unknown, unknown},
		{`"status" in pr.checks.provider`, no, unknown, unknown},
		// Some check is bad, and none is.
		{`pr.checks.conclusion in ["success", "failure"]`, yes, yes, unknown},
		{`!(pr.checks.conclusion in ["failure", "cancelled"])`, yes, unknown, unknown},
		{`!(pr.checks.conclusion =~ /^[^s]/)`, yes, unknown, unknown},
		{`thread && !("deploy" in pr.checks.name)`, yes, unknown, unknown},
		{`project && !("deploy" in pr.checks.name)`, no, no, no},
		{`thread || "deploy" in pr.checks.name`, yes, yes, yes},
	} {
		for _, st := range states {
			want := tt.partial
			switch st.name {
			case "complete":
				want = tt.complete
			case "failed first fetch":
				want = tt.none
			}
			t.Run(st.name+"/"+tt.src, func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					e := newChecksEnv(t)
					st.make(e)
					a := e.eval(tt.src)
					got := no
					switch {
					case a.ok:
						got = yes
					case a.unknown:
						got = unknown
						if !strings.HasPrefix(a.reason, "not known") || !strings.Contains(a.reason, tt.src) || !strings.Contains(a.reason, st.why) {
							t.Errorf("reason %q, want %q in it", a.reason, st.why)
						}
					}
					if got != want {
						t.Errorf("%s, want %s", got, want)
					}
				})
			})
		}
	}
}

// Whether the list is complete is news by itself, with the same checks in it.
func TestChecksCompletenessIsAnnounced(t *testing.T) {
	passed := checksOf("c1", "success")
	for _, tt := range []struct {
		name     string
		from, to CheckList
		err      error
		head     string
		told     int
		ok       bool // whether none failed, as far as known in the end
	}{
		{name: "the same", from: passed, to: passed, ok: true},
		{name: "truncated now", from: passed, to: truncated(passed), told: 1},
		{name: "all of them now", from: truncated(passed), to: passed, told: 1, ok: true},
		{name: "an older copy now", from: passed, to: stale(passed), told: 1},
		{name: "read again after a failure", from: stale(passed), to: passed, told: 1, ok: true},
		{name: "failed", from: passed, err: errOffline, told: 1},
		{name: "another head, then its checks", from: passed, to: checksOf("c2", "success"), head: "c2", told: 2, ok: true},
		{name: "another head, then a failure", from: passed, err: errOffline, head: "c2", told: 2},
		{name: "the head that it has", from: passed, to: passed, head: "c1", ok: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				const clause = `!("failure" in pr.checks.conclusion)`
				e := newChecksEnv(t)
				e.facts.list = tt.from
				e.eval(clause)
				if n := e.told(); n != 1 {
					t.Fatalf("told %d times of the first answer", n)
				}
				e.facts.list, e.facts.err = tt.to, tt.err
				e.push(tt.head)
				if n := e.told(); n != tt.told {
					t.Errorf("told %d times, want %d", n, tt.told)
				}
				if a := e.eval(clause); a.ok != tt.ok {
					t.Errorf("%+v, want ok %v", a, tt.ok)
				}
			})
		})
	}
}

// Checks that cannot be read are tried again at growing intervals while someone asks, however
// often, and whoever waits for them hears when they are there.
func TestChecksRetry(t *testing.T) {
	const clause = `!("failure" in pr.checks.conclusion)`
	synctest.Test(t, func(t *testing.T) {
		e := newChecksEnv(t)
		e.facts.err = errOffline
		e.eval(clause)
		if n := e.told(); n != 1 {
			t.Fatalf("told %d times of the first failure, want 1", n)
		}
		tries := 1
		for _, wait := range []time.Duration{15 * time.Second, 30 * time.Second, time.Minute, 2 * time.Minute,
			4 * time.Minute, 8 * time.Minute, checksFresh, checksFresh} {
			time.Sleep(wait - time.Nanosecond)
			for range 3 {
				e.eval(clause)
			}
			if n := e.told(); n != 0 || e.facts.fetches != tries {
				t.Fatalf("before %v: told %d times, %d fetches, want 0 and %d", wait, n, e.facts.fetches, tries)
			}
			time.Sleep(time.Nanosecond)
			if n := e.told(); n != 1 {
				t.Fatalf("after %v: told %d times that it is time, want 1", wait, n)
			}
			for range 3 {
				e.eval(clause)
			}
			if tries++; e.told() != 0 || e.facts.fetches != tries {
				t.Fatalf("after %v: %d fetches, want %d and nothing new to tell", wait, e.facts.fetches, tries)
			}
		}

		e.facts.list, e.facts.err = checksOf("c1", "success"), nil
		time.Sleep(checksFresh)
		e.told()
		e.eval(clause)
		if n := e.told(); n != 1 || !e.eval(clause).ok {
			t.Errorf("told %d times that the checks are there, want 1; %+v", n, e.eval(clause))
		}

		// A failure after that starts anew, and with nobody asking any more it ends.
		e.facts.err = errOffline
		e.push("")
		tries = e.facts.fetches
		time.Sleep(15 * time.Second)
		if n := e.told(); n != 2 { // the failure, then that it is time
			t.Errorf("told %d times, want 2", n)
		}
		time.Sleep(24 * time.Hour)
		if n := e.told(); n != 0 || e.facts.fetches != tries {
			t.Errorf("nobody asks: told %d times, %d fetches, want 0 and %d", n, e.facts.fetches, tries)
		}
	})
}
