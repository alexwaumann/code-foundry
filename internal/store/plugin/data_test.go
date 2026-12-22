package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The "values" plugin watches the text of test.branch from its Init on, and has commands for
// the rest of what a backend does with the app's resources.

var topic = pageapi.PRBranchArgs{Repo: "o/r", Branch: "topic"}

func init() {
	extraHelpers["values"] = func() int {
		if err := pluginsdk.Serve(dataPlugin()); err != nil {
			fmt.Fprintln(os.Stderr, "serve:", err)
			return 1
		}
		return 0
	}
}

func dataPlugin() pluginsdk.Plugin {
	var mu sync.Mutex
	var heard []string
	changed := make(chan struct{}) // closed, and made anew, when heard grows
	return pluginsdk.Plugin{
		Init: func(_ context.Context, h *pluginsdk.Host) error {
			updates, err := pluginsdk.Watch(context.Background(), h, onBranch, topic, "text")
			if err != nil {
				return err
			}
			go func() {
				for u := range updates {
					line := fmt.Sprintf("%.20s n=%d", u.Value.Text, u.Value.N)
					if u.Err != nil {
						line = fmt.Sprintf("%s: %v", pageapi.CodeOf(u.Err), u.Err)
						if u.Kept {
							line += ", still " + u.Value.Text
						}
					}
					mu.Lock()
					heard = append(heard, line)
					close(changed)
					changed = make(chan struct{})
					mu.Unlock()
				}
			}()
			return nil
		},
		Commands: map[string]pluginsdk.CommandFunc{
			// What the watch of Init has had so far, once it is not what the argument after says.
			"heard": func(ctx context.Context, _ *pluginsdk.Host, r pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				for {
					mu.Lock()
					got, next := strings.Join(heard, "|"), changed
					mu.Unlock()
					if got != r.Arg("after") {
						return msg(got)
					}
					select {
					case <-next:
					case <-ctx.Done():
						return pluginsdk.CommandResult{}, ctx.Err()
					}
				}
			},
			// The codes of reads that are refused, and of one that fails.
			"refused": func(ctx context.Context, h *pluginsdk.Host, _ pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				var out []string
				_, err := pluginsdk.Read(ctx, h, onBranch, topic, "txet")
				out = append(out, fmt.Sprintf("%s %v", pageapi.CodeOf(err), err))
				_, err = pluginsdk.Read(ctx, h, onBranch, pageapi.PRBranchArgs{Repo: "o/r", Branch: "-b"})
				out = append(out, fmt.Sprintf("%s %v", pageapi.CodeOf(err), err))
				_, err = pluginsdk.Read(ctx, h, onBranch, pageapi.PRBranchArgs{Repo: "o/r", Branch: "gone"})
				out = append(out, fmt.Sprintf("%s %v", pageapi.CodeOf(err), err))
				_, err = pluginsdk.Read(ctx, h, pageapi.NewRead[pageapi.None, value]("test.unknown", pageapi.AnyPage), pageapi.None{})
				out = append(out, fmt.Sprintf("%s %v", pageapi.CodeOf(err), err))
				return msg(strings.Join(out, "\n"))
			},
			// How many watches it can have besides the one of Init, and what the next one is told.
			"many": func(ctx context.Context, h *pluginsdk.Host, _ pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				ctx, cancel := context.WithCancel(ctx)
				var open []<-chan pluginsdk.Update[value]
				defer func() {
					cancel()
					for _, updates := range open {
						for range updates {
						}
					}
				}()
				for n := 0; ; n++ {
					updates, err := pluginsdk.Watch(ctx, h, onBranch, topic)
					if err != nil {
						return msg(fmt.Sprintf("%d, then %s: %v", n, pageapi.CodeOf(err), err))
					}
					if u := <-updates; u.Err != nil {
						return msg(u.Err.Error())
					}
					open = append(open, updates)
				}
			},
			// Many large values at once, in answers to reads and to watches.
			"large": func(ctx context.Context, h *pluginsdk.Host, _ pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				ctx, cancel := context.WithCancel(ctx)
				defer cancel()
				sizes := make(chan int)
				for range 8 {
					go func() {
						v, _ := pluginsdk.Read(ctx, h, onBranch, topic)
						sizes <- len(v.Text)
					}()
					go func() {
						updates, err := pluginsdk.Watch(ctx, h, onBranch, topic)
						if err != nil {
							sizes <- 0
							return
						}
						sizes <- len((<-updates).Value.Text)
					}()
				}
				total := 0
				for range 16 {
					total += <-sizes
				}
				return msg(fmt.Sprint(total))
			},
		},
	}
}

// withDataPlugin is c with that plugin running.
func withDataPlugin(t *testing.T) *clock {
	t.Helper()
	c := newClock(t)
	mf := pluginsdk.Manifest{Name: "values", DisplayName: "Data", Version: "0.1.0", Protocol: pluginsdk.ProtocolVersion, Exec: []string{"bin/plugin"}}
	// The commands' limit is the largest there is: these tests are not about it, and "heard"
	// waits for what the plugin hears and "large" moves 24 MB, which a busy machine can take
	// long over. go test's own timeout is the guard for a hang.
	for _, name := range []string{"heard", "refused", "many", "large"} {
		mf.Commands = append(mf.Commands, pluginsdk.CommandSpec{Name: name, Title: name, TimeoutSeconds: pluginsdk.MaxTimeoutSeconds})
	}
	mf.Commands[0].Args = []pluginsdk.ArgSpec{{Name: "after"}}
	c.install(c.opts.Dir, "values", "values", mf)
	c.start()
	if _, err := c.m.Enable(t.Context(), "values", true); err != nil {
		t.Fatal(err)
	}
	c.waitState("values", plugin.StateRunning)
	return c
}

func (c *clock) ask(name string) string {
	c.t.Helper()
	return c.askWith(name, nil)
}

func (c *clock) askWith(name string, args map[string]string) string {
	c.t.Helper()
	res, err := c.invoke("plugin.values."+name, args, command.Context{})
	if err != nil {
		c.t.Fatal(err)
	}
	return res.Message
}

// wantHeard waits until the plugin has heard want: each ask returns once it has heard more.
func (c *clock) wantHeard(want string) {
	c.t.Helper()
	got := c.ask("heard")
	for got != want {
		if !strings.HasPrefix(want, got) {
			c.t.Fatalf("the plugin heard %q, want %q", got, want)
		}
		got = c.askWith("heard", map[string]string{"after": got})
	}
}

// A backend's watch is one more listener of the producer that pages and the command line
// share. It hears of the fields it selected, and of a failure, and goes on in the plugin's next
// process.
func TestBackendWatch(t *testing.T) {
	c := withDataPlugin(t)
	c.wantHeard("first n=0")
	for range 10 {
		ch, err := c.m.WatchData(t.Context(), plugin.DataCall{Resource: "test.branch", Args: branchArgs, Select: []string{"text"}})
		if err != nil {
			t.Fatal(err)
		}
		wantData(t, "the command line", snapshot(t, ch), `{"text":"first"}`)
	}
	wantData(t, "a page", snapshot(t, c.follow("text")), `{"text":"first"}`)
	if c.count() != 1 {
		t.Fatalf("%d reads for one value", c.count())
	}
	c.poll("first", nil)
	c.poll("second", nil)
	c.wantHeard("first n=0|second n=0")
	c.poll("", pageapi.Errorf(pageapi.Unavailable, "offline"))
	const offline = "first n=0|second n=0|unavailable: offline, still second"
	c.wantHeard(offline)
	c.poll("", pageapi.Errorf(pageapi.NotFound, "gone"))
	c.wantHeard(offline + "|not-found: gone")
	c.poll("", pageapi.Errorf(pageapi.Unavailable, "offline"))
	c.wantHeard(offline + "|not-found: gone|unavailable: offline")
	c.poll("third", nil)
	c.wantHeard(offline + "|not-found: gone|unavailable: offline|third n=0")

	pid := c.waitState("values", plugin.StateRunning).PID
	if _, err := c.m.Restart(t.Context(), "values"); err != nil {
		t.Fatal(err)
	}
	c.wait("values", "another process", func(p plugin.Plugin) bool { return p.State == plugin.StateRunning && p.PID != pid })
	c.wantHeard("third n=0")
	c.poll("fourth", nil)
	c.wantHeard("third n=0|fourth n=0")
}

// A backend's watches end with its process, and with the last of them the producer.
func TestBackendWatchEnds(t *testing.T) {
	c := withDataPlugin(t)
	c.wantHeard("first n=0")
	if _, err := c.m.Disable(t.Context(), "values"); err != nil {
		t.Fatal(err)
	}
	for range 500 {
		if c.touch("topic") == 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the producer goes on")
}

func TestBackendRefusals(t *testing.T) {
	c := withDataPlugin(t)
	want := strings.Join([]string{
		`invalid test.branch has no field "txet" to select`,
		`invalid expected a branch name`,
		`not-found no such branch`,
		`invalid there is no resource "test.unknown"`,
	}, "\n")
	if got := c.ask("refused"); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
	for range 3 { // those whose channel has closed make room again
		if got := c.ask("many"); got != "127, then too-many: the plugin already has 128 watches: end those it has no use for" {
			t.Error(got)
		}
	}
}

// The host tells a plugin that has stopped reading by how much waits for it, so many large
// values must not look like one.
func TestBackendLargeValues(t *testing.T) {
	c := withDataPlugin(t)
	pid := c.waitState("values", plugin.StateRunning).PID
	c.wantHeard("first n=0")
	c.poll(strings.Repeat("x", 1<<20+1<<19), nil)
	c.wantHeard("first n=0|" + strings.Repeat("x", 20) + " n=0")
	if got, want := c.ask("large"), fmt.Sprint(16*(1<<20+1<<19)); got != want {
		t.Errorf("got %s bytes, want %s", got, want)
	}
	if p := c.waitState("values", plugin.StateRunning); p.PID != pid || strings.Contains(c.logText("values"), "queue full") {
		t.Errorf("the plugin was restarted:\n%s", c.logText("values"))
	}
}

// Who has no page names any thread, and is in one for an operation that gets none.
func TestDataCallThread(t *testing.T) {
	e := testOps(t, func(*bus.Bus) []plugin.Provider {
		return []plugin.Provider{
			plugin.Watched(onThread, fake[threadArgs]{}),
			plugin.Watched(byDefault, fake[defaultArgs]{}),
			plugin.OneShot(once, fake[moodArgs]{}),
		}
	})
	e.start()
	for name, tc := range map[string]struct {
		call plugin.DataCall
		want string // the arguments that the provider got
		fail string
	}{
		"its own thread":            {call: plugin.DataCall{Resource: "test.thread", Thread: "s-1"}, want: `{"id":"s-1"}`},
		"another thread":            {call: plugin.DataCall{Resource: "test.thread", Args: `{"id":"s-2"}`, Thread: "s-1"}, want: `{"id":"s-2"}`},
		"no thread":                 {call: plugin.DataCall{Resource: "test.thread"}, fail: "test.thread needs a thread"},
		"a default, its own":        {call: plugin.DataCall{Resource: "test.default", Thread: "s-1"}, want: `{"thread":"s-1"}`},
		"a default, another":        {call: plugin.DataCall{Resource: "test.default", Args: `{"thread":"s-2"}`, Thread: "s-1"}, want: `{"thread":"s-2"}`},
		"a default that is nothing": {call: plugin.DataCall{Resource: "test.default"}, want: `{}`},
		"an unknown argument":       {call: plugin.DataCall{Resource: "test.default", Args: `{"tread":"s-2"}`}, fail: `test.default does not accept "tread"`},
		"an unknown resource":       {call: plugin.DataCall{Resource: "test.nothing"}, fail: `there is no resource "test.nothing"`},
	} {
		t.Run(name, func(t *testing.T) {
			got := e.m.ReadData(t.Context(), tc.call)
			if tc.fail != "" {
				wantFailure(t, got, pageapi.Invalid, tc.fail)
				return
			}
			var v value
			if err := errors.Join(got.Err, json.Unmarshal(got.Data, &v)); err != nil || v.Text != tc.want {
				t.Errorf("the provider got %s, want %s (%v)", v.Text, tc.want, err)
			}
		})
	}
	_, err := e.m.WatchData(t.Context(), plugin.DataCall{Resource: "test.mood", Args: `{"mood":"calm"}`})
	wantFailure(t, plugin.ResourceSnapshot{Err: err}, pageapi.Invalid, "test.mood cannot be watched, only read")
}

// What one thread runs has its own number of watches.
func TestCallerWatchLimit(t *testing.T) {
	c := newClock(t)
	c.start()
	watch := func(thread string) error {
		_, err := c.m.WatchData(t.Context(), plugin.DataCall{Resource: "test.branch", Args: branchArgs, Thread: thread})
		return err
	}
	for range 64 {
		if err := watch("s-1"); err != nil {
			t.Fatal(err)
		}
	}
	wantFailure(t, plugin.ResourceSnapshot{Err: watch("s-1")}, pageapi.TooMany, "there are already 64 watches from here: end those nobody reads")
	if err := watch(""); err != nil {
		t.Error(err)
	}
}
