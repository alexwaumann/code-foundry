package gh_test

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/daemon/daemontest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A check of o/web#1 waits in the queue, and then runs: the counts stay one pending of one. Two
// requests overlap, one asked for before it ran and answered after the other, asked for once it
// ran, landed. Whichever is late, both answer that it runs, and the next read too.
func TestLateCheckAnswerReadOnce(t *testing.T) {
	tests := map[string]struct {
		late, early string // the resources read; the late one is asked for first
		hold        string // the late one's request to GitHub
	}{
		"the checks are late": {late: checksPart, early: wholePR, hold: "PullRequest"},
		"the detail is late":  {late: wholePR, early: checksPart, hold: "PullRequestFull"},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			c := startChecks(t)
			defer c.gate.Release()
			held := c.gate.Hold(tt.hold)
			type reply struct {
				status string
				err    error
			}
			late := make(chan reply, 1)
			go func() {
				status, err := c.read(t.Context(), tt.late)
				late <- reply{status, err}
			}()
			select {
			case <-held:
			case r := <-late:
				t.Fatalf("%s answered without asking GitHub: %+v", tt.late, r)
			}
			c.gate.Run()
			if status, err := c.read(t.Context(), tt.early); err != nil || status != "in-progress" {
				t.Fatalf("%s: %q, %v", tt.early, status, err)
			}
			c.gate.Release()
			if r := <-late; r.err != nil || r.status != "in-progress" {
				t.Errorf("the late %s: %q, %v; want in-progress", tt.late, r.status, r.err)
			}
			for _, resource := range []string{checksPart, wholePR} {
				if status, err := c.read(t.Context(), resource); err != nil || status != "in-progress" {
					t.Errorf("%s after: %q, %v", resource, status, err)
				}
			}
		})
	}
}

// The same overlap on a watch of the checks: the watch never shows the queue once a request has
// told that the check runs, whether its own read or the refresh's is the late one.
func TestLateCheckAnswerWatched(t *testing.T) {
	tests := map[string]struct {
		// overlap opens the watch and has the check run with a request held over it; it ends
		// once both requests are answered and the watch showed that the check runs.
		overlap func(t *testing.T, c checkDaemon) *checksWatch
		// shows is what the watch shows, the same twice in a row counted once.
		shows []string
	}{
		"the watch's read is late": {shows: []string{"in-progress", "completed"}, overlap: func(t *testing.T, c checkDaemon) *checksWatch {
			c.age() // the watch asks for the rows held again
			held := c.gate.Hold("Checks")
			w := c.watch(t)
			<-held
			c.gate.Run()
			if err := c.refresh(t.Context()); err != nil {
				t.Fatal(err)
			}
			c.gate.Release()
			w.until(t, "in-progress")
			return w
		}},
		"the refresh is late": {shows: []string{"queued", "in-progress", "completed"}, overlap: func(t *testing.T, c checkDaemon) *checksWatch {
			w := c.watch(t)
			w.until(t, "queued")
			held := c.gate.Hold("PullRequestFull")
			refreshed := make(chan error, 1)
			go func() { refreshed <- c.refresh(t.Context()) }()
			select {
			case <-held:
			case err := <-refreshed:
				t.Fatalf("the refresh answered without asking GitHub: %v", err)
			}
			c.gate.Run()
			c.age()
			if status, err := c.read(t.Context(), checksPart); err != nil || status != "in-progress" {
				t.Fatalf("the checks: %q, %v", status, err)
			}
			w.until(t, "in-progress")
			c.gate.Release()
			if err := <-refreshed; err != nil {
				t.Fatal(err)
			}
			return w
		}},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			c := startChecks(t)
			defer c.gate.Release()
			if err := c.refresh(t.Context()); err != nil {
				t.Fatal(err)
			}
			w := tt.overlap(t, c)
			// Something later that the watch shows: what it showed before is all there.
			c.gate.Set(gh.StatusCompleted)
			c.age()
			if status, err := c.read(t.Context(), checksPart); err != nil || status != "completed" {
				t.Fatalf("the checks: %q, %v", status, err)
			}
			w.until(t, "completed")
			if shown := slices.Compact(w.shown); !slices.Equal(shown, tt.shows) {
				t.Errorf("the watch showed %v, want %v", shown, tt.shows)
			}
		})
	}
}

// A check has the same id in the checks part of pr.get and in the whole of it, and keeps it from the queue to running,
// so that a page follows it across reads rather than by its place in the list.
func TestCheckIDAcrossReads(t *testing.T) {
	c := startChecks(t)
	ids := func() map[string]pageapi.Check {
		t.Helper()
		out := map[string]pageapi.Check{}
		for _, resource := range []string{checksPart, wholePR} {
			items, err := c.items(t.Context(), resource)
			if err != nil || len(items) != 1 {
				t.Fatalf("%s: %+v, %v", resource, items, err)
			}
			out[resource] = items[0]
		}
		return out
	}
	queued := ids()
	c.gate.Run()
	c.age()
	running := ids()
	for resource, q := range queued {
		r := running[resource]
		if q.ID == "" || q.CheckRunID == 0 || r.ID != q.ID || r.CheckRunID != q.CheckRunID || r.Status != "in-progress" {
			t.Errorf("%s: queued %+v, running %+v", resource, q, r)
		}
	}
	if queued[checksPart].ID != queued[wholePR].ID {
		t.Errorf("the checks have %q, the pull request %q", queued[checksPart].ID, queued[wholePR].ID)
	}
}

type checkDaemon struct {
	d    *daemontest.Daemon
	gate *gh.CheckGate
	// clock is how far the store's clock is ahead.
	clock *atomic.Int64
}

func startChecks(t *testing.T) checkDaemon {
	config, gate := gh.NewCheckGate()
	c := checkDaemon{gate: gate, clock: new(atomic.Int64)}
	c.d = daemontest.Start(t, func(o *gh.Options) {
		config(o)
		o.DetailTTL = time.Minute
		o.HotPollInterval = 100 * time.Hour // nothing but the reads asks for the checks
		o.Now = func() time.Time { return time.Now().Add(time.Duration(c.clock.Load())) }
	})
	return c
}

// age makes every copy held old, so that the next read asks GitHub.
func (c checkDaemon) age() { c.clock.Add(int64(time.Minute)) }

// read reads resource once and says the check's status.
func (c checkDaemon) read(ctx context.Context, resource string) (string, error) {
	items, err := c.items(ctx, resource)
	if err != nil || len(items) != 1 {
		return "", err
	}
	return string(items[0].Status), nil
}

// items reads resource once: the checks in it.
func (c checkDaemon) items(ctx context.Context, resource string) ([]pageapi.Check, error) {
	res, err := c.d.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{
		Name: "pr.get", Args: map[string]string{"repo": "o/web", "number": "1", "select": strings.Join(selected[resource], "\n")},
		Context: &v1.UiContext{ActiveView: "settings"}, Yes: true, Confirmed: true}))
	if err != nil {
		return nil, err
	}
	return itemsIn([]byte(res.Msg.ResultJson))
}

func (c checkDaemon) refresh(ctx context.Context) error {
	_, err := c.d.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{
		Name: "pr.get", Args: map[string]string{"repo": "o/web", "number": "1", "fresh": "true"},
		Context: &v1.UiContext{ActiveView: "settings"}, Yes: true, Confirmed: true}))
	return err
}

// The two ways to read a pull request's checks: pr.get with only the checks selected, which reads
// those alone, and the whole of pr.get, which reads the detail.
const (
	checksPart = "the checks"
	wholePR    = "the pull request"
)

// selected is the selection of each.
var selected = map[string][]string{checksPart: {"commit.sha", "commit.checks", "fetchedAt", "error"}, wholePR: nil}

// itemsIn are the checks in data, a value of pr.get.
func itemsIn(data []byte) ([]pageapi.Check, error) {
	var d pageapi.PullRequestDetail
	err := json.Unmarshal(data, &d)
	return d.Commit.Checks.Items, err
}

// checksWatch is a watch of the checks and every status it showed.
type checksWatch struct {
	stream *connect.ServerStreamForClient[v1.WatchCommandResponse]
	shown  []string
}

func (c checkDaemon) watch(t *testing.T) *checksWatch {
	t.Helper()
	stream, err := c.d.Command.Watch(t.Context(), connect.NewRequest(&v1.WatchCommandRequest{Name: "pr.get",
		Args:    map[string]string{"repo": "o/web", "number": "1", "select": strings.Join(selected[checksPart], "\n")},
		Context: &v1.UiContext{ActiveView: "settings"}}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = stream.Close() })
	return &checksWatch{stream: stream}
}

// until takes what the watch shows until it shows status.
func (w *checksWatch) until(t *testing.T, status string) {
	t.Helper()
	for w.stream.Receive() {
		m := w.stream.Msg()
		if m.Heartbeat != nil {
			continue
		}
		if m.Error != "" {
			t.Fatalf("the watch failed: %s", m.Error)
		}
		items, err := itemsIn([]byte(m.DataJson))
		if err != nil || len(items) != 1 {
			t.Fatalf("the watch showed %s: %v", m.DataJson, err)
		}
		got := string(items[0].Status)
		if w.shown = append(w.shown, got); got == status {
			return
		}
	}
	t.Fatalf("the watch ended at %v: %v", w.shown, w.stream.Err())
}
