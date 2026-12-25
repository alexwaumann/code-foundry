package pageop_test

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"
	"google.golang.org/protobuf/types/dynamicpb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// threaded are deps with threads, which the app's own service answers for too.
type threaded struct {
	pageop.Deps
	store *threadtest.Fake
}

func threadDeps() threaded {
	d := threaded{Deps: deps()}
	d.store = threadtest.New(d.Bus)
	d.Thread = api.NewThread(d.store, d.Bus)
	d.Threads = pageop.NewThreads(d.store, api.ThreadMessages())
	return d
}

// readCounter counts what each provider of threads asks for once in each read.
type readCounter struct {
	pageop.ThreadStore
	pageop.ThreadReads
	n       atomic.Int32
	refused atomic.Bool // Select fails
}

// count makes d's providers ask the counter.
func (d *threaded) count() *readCounter {
	c := &readCounter{ThreadStore: d.store, ThreadReads: d.Thread}
	messages := api.ThreadMessages()
	agents, message := messages.Agents, messages.Thread
	messages.Agents = func(runs []thread.AgentRun) []*v1.ThreadAgentRun { c.n.Add(1); return agents(runs) }
	messages.Thread = func(t thread.Thread) *v1.Thread {
		if t.ID == "" { // usage.get has its prices from a thread that is none
			c.n.Add(1)
		}
		return message(t)
	}
	d.Thread, d.Threads = c, pageop.NewThreads(c, messages)
	return c
}

func (c *readCounter) take() int { return int(c.n.Swap(0)) }

func (c *readCounter) Select(ctx context.Context, o thread.ListOptions) (thread.Selection, error) {
	if o.Limit > 0 { // without one it is to know whom the list concerns
		c.n.Add(1)
	}
	if c.refused.Load() {
		return thread.Selection{}, thread.ErrInvalidArgument
	}
	return c.ThreadStore.Select(ctx, o)
}

func (c *readCounter) ListRemoved(ctx context.Context, o thread.ListOptions) ([]thread.RemovedThread, error) {
	c.n.Add(1)
	return c.ThreadStore.ListRemoved(ctx, o)
}

func (c *readCounter) Transcript(ctx context.Context, id string, q thread.TranscriptQuery) (thread.TranscriptPage, error) {
	c.n.Add(1)
	return c.ThreadStore.Transcript(ctx, id, q)
}

func (c *readCounter) PendingItems(ctx context.Context, id string) ([]thread.Item, error) {
	c.n.Add(1)
	return c.ThreadStore.PendingItems(ctx, id)
}

// List is how a read finds a thread by the end of its id.
func (c *readCounter) List(ctx context.Context, q *connect.Request[v1.ListThreadsRequest]) (*connect.Response[v1.ListThreadsResponse], error) {
	c.n.Add(1)
	return c.ThreadReads.List(ctx, q)
}

func (c *readCounter) McpStatus(ctx context.Context, q *connect.Request[v1.McpStatusRequest]) (*connect.Response[v1.McpStatusResponse], error) {
	c.n.Add(1)
	return c.ThreadReads.McpStatus(ctx, q)
}

func (c *readCounter) ListSubscriptions(ctx context.Context, subscriberThreadID string) ([]*v1.ThreadSubscription, error) {
	c.n.Add(1)
	return c.ThreadReads.ListSubscriptions(ctx, subscriberThreadID)
}

func (c *readCounter) Checkouts(ctx context.Context, id, cwd string) (*command.ThreadCheckoutsResult, error) {
	c.n.Add(1)
	return c.ThreadReads.Checkouts(ctx, id, cwd)
}

// threadWatches are the watches of threads, with the events that each reads again at.
var threadWatches = []struct {
	op, args string
	at       []string
	every    time.Duration // it also reads at this interval
}{
	{"thread.list", `{}`, []string{"the thread", "another thread", "its requests", "another's requests"}, 0},
	{"thread.list", `{"project":"p-1"}`, []string{"the thread", "a project", "its project", "its requests"}, 0},
	{"thread.list", `{"workspace":"w-1"}`, []string{"the thread", "a workspace", "its requests"}, 0},
	{"thread.list", `{"thread":["00a1"]}`, []string{"the thread", "its requests"}, 0},
	{"thread.list", `{"removed":"only"}`, []string{"a removed thread"}, 10 * time.Minute},
	{"thread.agents", `{"thread":"s-0000000000a1"}`, []string{"the thread"}, 0},
	{"usage.get", `{"thread":"s-0000000000a1"}`, []string{"the thread"}, 0},
	{"usage.get", `{}`, []string{"the thread", "another thread", "a removed thread", "the usage of removed ones"}, 0},
	{"thread.read", `{"thread":"s-0000000000a1"}`, []string{"an item", "an item's change", "an item's text", "a new conversation"}, 0},
	{"mcp.list", `{"thread":"s-0000000000a1"}`, []string{"its MCP servers"}, 0},
	{"thread.subscriptions", `{"thread":"s-0000000000a1"}`, []string{"its subscriptions"}, 10 * time.Minute},
	{"thread.subscriptions", `{}`, []string{"its subscriptions", "another's subscriptions"}, 10 * time.Minute},
	{"worktree.list", `{"thread":"s-0000000000a1"}`, []string{"the thread", "a workspace", "its project", "its project's checkouts", "its project's setup"}, 0},
}

// watchReads is how many reads of the store one value of a watch takes, where that is more than
// one: a list asks what each of its running threads waits for, and one that names threads also
// for the removed ones.
var watchReads = map[string]int{
	`thread.list {}`:                  3,
	`thread.list {"project":"p-1"}`:   2,
	`thread.list {"workspace":"w-1"}`: 2,
	`thread.list {"thread":["00a1"]}`: 3,
}

// Each watch of threads reads again at what may change its value and at nothing else.
func TestThreadWatches(t *testing.T) {
	const a, b = "s-0000000000a1", "s-0000000000b2"
	one := thread.Thread{ID: a, State: thread.StateConnected, ProjectID: "p-1", WorktreePath: "/w", WorkspaceID: "w-1"}
	other := thread.Thread{ID: b, State: thread.StateConnected, ProjectID: "p-2"}
	log := func(e thread.ThreadEvent) func(*bus.Bus) int { return publish(e) }
	events := map[string]func(*bus.Bus) int{
		"the thread":                  publish[thread.Event](thread.Updated{Thread: one}),
		"another thread":              publish[thread.Event](thread.Updated{Thread: other}),
		"a removed thread":            publish[thread.Event](thread.Removed{ID: "s-0000000000c3"}),
		"the usage of removed ones":   publish[thread.Event](thread.RetiredUsage{}),
		"an item":                     log(thread.ItemAppended{ThreadID: a}),
		"an item's change":            log(thread.ItemUpdated{ThreadID: a}),
		"an item's text":              log(thread.ItemDelta{ThreadID: a}),
		"a new conversation":          log(thread.ItemsReset{ThreadID: a}),
		"another's item":              log(thread.ItemDelta{ThreadID: b}),
		"its requests":                log(thread.PendingChanged{ThreadID: a}),
		"another's requests":          log(thread.PendingChanged{ThreadID: b}),
		"its MCP servers":             log(thread.McpChanged{ThreadID: a}),
		"another's MCP servers":       log(thread.McpChanged{ThreadID: b}),
		"its slash commands":          log(thread.SlashCommandsChanged{ThreadID: a}),
		"another's slash commands":    log(thread.SlashCommandsChanged{ThreadID: b}),
		"its subscriptions":           publish(thread.SubscriptionsChanged{SubscriberID: a}),
		"another's subscriptions":     publish(thread.SubscriptionsChanged{SubscriberID: b}),
		"its project's checkouts":     publish(project.GitStatusChanged{ProjectID: "p-1"}),
		"another project's checkouts": publish(project.GitStatusChanged{ProjectID: "p-2"}),
		"its project's setup":         publish[action.Event](action.RunUpdated{Run: action.Run{ProjectID: "p-1", Trigger: action.TriggerWorktreeCreate}}),
		"another project's setup":     publish[action.Event](action.RunUpdated{Run: action.Run{ProjectID: "p-2", Trigger: action.TriggerWorktreeCreate}}),
		"an action the user ran":      publish[action.Event](action.RunUpdated{Run: action.Run{ProjectID: "p-1", Trigger: action.TriggerUser}}),
		"its project":                 publish[project.Event](project.ProjectUpdated{Project: project.Project{ID: "p-1", Name: "new"}}),
		"a project":                   publish[project.Event](project.ProjectRemoved{ID: "p-9"}),
		"a workspace":                 publish[workspace.Event](workspace.Removed{ID: "w-9"}),
	}
	for _, tc := range threadWatches {
		t.Run(tc.op+" "+tc.args, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				d := threadDeps()
				d.store.Put(one)
				d.store.Put(other)
				c := d.count()
				m := manager(t, d.Deps)
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				values, err := m.WatchData(ctx, plugin.DataCall{Resource: tc.op, Args: tc.args})
				if err != nil {
					t.Fatal(err)
				}
				synctest.Wait()
				if first := <-values; first.Err != nil || c.take() == 0 {
					t.Fatalf("the first value: %s %v", first.Data, first.Err)
				}
				reads := cmp.Or(watchReads[tc.op+" "+tc.args], 1)
				for _, name := range slices.Sorted(maps.Keys(events)) {
					time.Sleep(1100 * time.Millisecond) // the longest that one value keeps the next waiting
					synctest.Wait()
					c.take()
					events[name](d.Bus)
					synctest.Wait()
					want := 0
					if slices.Contains(tc.at, name) {
						want = reads
					}
					if got := c.take(); got != want {
						t.Errorf("after %s: %d reads, want %d", name, got, want)
					}
				}
				time.Sleep(time.Hour)
				synctest.Wait()
				if got := c.take(); (got > 0) != (tc.every > 0) || tc.every > 0 && got > int(time.Hour/tc.every)+1 {
					t.Errorf("%d reads in an hour without an event, every %v", got, tc.every)
				}
				cancel()
				synctest.Wait()
				for name, event := range events {
					if n := event(d.Bus); n != 0 {
						t.Errorf("%d still listen for %s after the page left", n, name)
					}
				}
			})
		})
	}
}

// A watch of a list reads again when one of its threads changes, or one comes or leaves, and
// not for what any other thread does.
func TestThreadListHearsOnlyItsThreads(t *testing.T) {
	at := time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)
	busy := thread.Thread{ID: "busy", ProjectID: "p-1", Status: thread.StatusBusy, CreatedAt: at.Add(3 * time.Hour)}
	idle := thread.Thread{ID: "idle", ProjectID: "p-2", Status: thread.StatusIdle, Labels: []string{"x"}, CreatedAt: at.Add(2 * time.Hour)}
	child := thread.Thread{ID: "child", ProjectID: "p-1", Status: thread.StatusIdle, CreatedBy: "busy", CreatedAt: at.Add(time.Hour)}
	old := thread.Thread{ID: "old", Status: thread.StatusIdle, ArchivedAt: at, CreatedAt: at}
	ember := thread.Thread{ID: "ember", Kind: thread.KindResident, ResidentName: "ember", Status: thread.StatusBusy}
	owned := thread.Thread{ID: "owned", Owner: "plugin:ci", Status: thread.StatusBusy}
	is := func(t thread.Thread, change func(*thread.Thread)) thread.Thread { change(&t); return t }
	named := func(t thread.Thread) thread.Thread { return is(t, func(t *thread.Thread) { t.Name += "!" }) }
	type step struct {
		what string
		put  thread.Thread // or what is removed, with its ID alone
		want bool
	}
	gone := func(id string) thread.Thread { return thread.Thread{ID: id} }
	for args, steps := range map[string][]step{
		`{}`: {
			{"one of them", named(busy), true},
			{"an archived one", named(old), false},
			{"one of the app's agents", named(ember), false},
			{"a plugin's own", named(owned), false},
			{"one that is archived now", is(busy, func(t *thread.Thread) { t.ArchivedAt = at }), true},
			{"the same one later", is(busy, func(t *thread.Thread) { t.ArchivedAt, t.Name = at, "?" }), false},
			{"a new one", thread.Thread{ID: "new"}, true},
			{"one that is removed", gone("idle"), true},
			{"an archived one that is removed", gone("old"), false},
		},
		`{"limit":1}`: {{"one over the limit", named(child), true}, {"none of them", named(old), false}},
		`{"status":"busy"}`: {
			{"one with another status", named(idle), false},
			{"one that starts to work", is(idle, func(t *thread.Thread) { t.Status = thread.StatusBusy }), true},
			{"one that is done", is(busy, func(t *thread.Thread) { t.Status = thread.StatusIdle }), true},
			{"the same one later", is(busy, func(t *thread.Thread) { t.Status, t.Name = thread.StatusIdle, "?" }), false},
		},
		`{"project":"p-1"}`: {
			{"one of another project", named(idle), false},
			{"one that came to it", is(idle, func(t *thread.Thread) { t.ProjectIDs = []string{"p-2", "p-1"} }), true},
		},
		`{"labels":["x"]}`:         {{"one without it", named(busy), false}, {"one with it", named(idle), true}},
		`{"thread":["old","new"]}`: {{"another", named(busy), false}, {"an archived one", named(old), true}, {"one that was not there", thread.Thread{ID: "new"}, true}},
		`{"resident":"include"}`:   {{"one of the app's agents", named(ember), true}},
		`{"resident":"only"}`:      {{"one of the app's agents", named(ember), true}, {"the user's", named(busy), false}},
		`{"plugin":"ci"}`:          {{"its own", named(owned), true}, {"the user's", named(busy), false}},
		`{"createdBy":"busy"}`:     {{"the one that made it", named(busy), false}, {"the one it made", named(child), true}},
		`{"descendantsOf":"busy"}`: {
			{"the thread itself", named(busy), true},
			{"one below it", named(child), true},
			{"one beside it", named(idle), false},
			{"a new one below that", thread.Thread{ID: "grandchild", CreatedBy: "child"}, true},
			{"a new one elsewhere", thread.Thread{ID: "new", CreatedBy: "idle"}, false},
		},
		`{"descendantsOf":"busy","status":"busy"}`: {
			{"one below it that does not match", named(child), false},
			{"a new one below that", thread.Thread{ID: "grandchild", CreatedBy: "child", Status: thread.StatusBusy}, true},
		},
		`{"sidebar":true}`: {
			{"one that another made", named(child), false},
			{"one that is in it", named(idle), true},
			{"the one that made another", gone("busy"), true},
			{"the one that it had made", is(child, func(t *thread.Thread) { t.Name = "in the sidebar now" }), true},
		},
	} {
		t.Run(args, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				d := threadDeps()
				for _, one := range []thread.Thread{busy, idle, child, old, ember, owned} {
					d.store.Put(one)
				}
				c := d.count()
				m := manager(t, d.Deps)
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				if _, err := m.WatchData(ctx, plugin.DataCall{Resource: "thread.list", Args: args}); err != nil {
					t.Fatal(err)
				}
				for _, s := range steps {
					time.Sleep(time.Second)
					synctest.Wait()
					c.take()
					if reflect.DeepEqual(s.put, gone(s.put.ID)) && s.put.ID != "new" {
						if err := d.store.Remove(ctx, s.put.ID); err != nil {
							t.Fatal(err)
						}
					} else {
						d.store.Put(s.put)
					}
					synctest.Wait()
					if got := c.take() > 0; got != s.want {
						t.Errorf("%s: read again is %t, want %t", s.what, got, s.want)
					}
				}
			})
		})
	}
}

// A list whose filter names what is not there yet says so, and is there once it is.
func TestThreadListThatCannotBeRead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := threadDeps()
		c := d.count()
		c.refused.Store(true)
		m := manager(t, d.Deps)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		values, err := m.WatchData(ctx, plugin.DataCall{Resource: "thread.list", Args: `{"project":"later"}`})
		if err != nil {
			t.Fatal(err)
		}
		if v := <-values; plugin.ReadErrorCode(v.Err) != pageapi.Invalid {
			t.Errorf("%s %v", v.Data, v.Err)
		}
		c.refused.Store(false)
		time.Sleep(time.Second)
		bus.Publish[project.Event](d.Bus, project.ProjectUpdated{Project: project.Project{ID: "later"}})
		if v := <-values; v.Err != nil || string(v.Data) != `{"items":[],"more":false,"total":0,"depths":[],"pending":[]}` {
			t.Errorf("%s %v", v.Data, v.Err)
		}
	})
}

// However many lists have a thread, it is written once for each time it changes, and what a
// list gives is what the declaration says.
func TestThreadIsWrittenOnceForEveryList(t *testing.T) {
	d := threadDeps()
	messages := api.ThreadMessages()
	message := messages.Thread
	written := 0
	messages.Thread = func(t thread.Thread) *v1.Thread { written++; return message(t) }
	d.Threads = pageop.NewThreads(d.store, messages)
	put := func(i int, name string) {
		by := ""
		if i > 0 {
			by = fmt.Sprintf("s-%d", i-1)
		}
		d.store.Put(thread.Thread{ID: fmt.Sprintf("s-%d", i), Name: name, CreatedBy: by, Labels: []string{"a"}, LinkedPullRequests: []thread.LinkedPullRequest{{Slug: "o/r", Number: i + 1}}})
	}
	for i := range 5 {
		put(i, "one")
	}
	m := manager(t, d.Deps)
	read := func(op, args string) {
		t.Helper()
		v := m.ReadArtifactResource(t.Context(), op, args)
		if v.Err != nil {
			t.Fatal(v.Err)
		}
		declared, err := pageapi.Resource(op, false)
		if err == nil {
			err = plugintest.CheckResult(declared, v.Data, false)
		}
		if err != nil {
			t.Error(err)
		}
	}
	all := func() {
		t.Helper()
		for _, args := range []string{`{}`, `{"limit":3}`, `{"labels":["a"]}`, `{"descendantsOf":"s-1"}`} {
			read("thread.list", args)
		}
		read("thread.list", `{"thread":["s-2"]}`)
	}
	for _, step := range []struct {
		what string
		do   func()
		want int
	}{
		{"at first", func() {}, 5},
		{"with no change", func() {}, 0},
		{"after one changed", func() { put(3, "two") }, 1},
		{"after one was put as it is", func() { put(3, "two") }, 0},
	} {
		step.do()
		if written = 0; true {
			all()
		}
		if written != step.want {
			t.Errorf("%s: wrote %d threads, want %d", step.what, written, step.want)
		}
	}
}

// transcriptPage is what a test reads of thread.read.
type transcriptPage struct {
	Items []struct {
		ID, Text  string
		Truncated bool
	}
	Before, After string
	ETag          string
}

func (p transcriptPage) ids() (out []string) {
	for _, it := range p.Items {
		out = append(out, it.ID)
	}
	return out
}

func readTranscript(t *testing.T, m *plugin.Manager, args map[string]any) (p transcriptPage, size int, err error) {
	t.Helper()
	raw, _ := json.Marshal(args)
	v := m.ReadArtifactResource(t.Context(), "thread.read", string(raw))
	if v.Err != nil {
		return p, 0, v.Err
	}
	if err := json.Unmarshal(v.Data, &p); err != nil {
		t.Fatal(err)
	}
	if err := plugintest.CheckResult(pageapi.ThreadRead.Operation, v.Data, false); err != nil {
		t.Error(err)
	}
	return p, len(v.Data), nil
}

// A long conversation comes in pages of a bounded size, and whoever goes through them in
// either direction gets each item once.
func TestTranscriptPages(t *testing.T) {
	d := threadDeps()
	d.store.Put(thread.Thread{ID: "s-1"})
	var items []thread.Item
	var want []string
	for i := range 130 {
		// The quotes are longer in JSON, and it is the JSON that has the limit.
		text := strings.Repeat(`"`, 12<<10)
		if i%10 == 0 {
			text += strings.Repeat("é", 12<<10) // over the limit of one item, in the middle of a character
		}
		items = append(items, thread.Item{ID: fmt.Sprintf("i-%d", i), Kind: thread.KindAssistantText, Text: text})
		want = append(want, items[i].ID)
	}
	d.store.PutItems("s-1", items...)
	d.store.AppendItem("s-1", thread.Item{ID: "newer", Kind: "of a later version of the app"})
	m := manager(t, d.Deps)

	walk := func(direction string, args map[string]any) (ids []string) {
		for range len(items) {
			p, size, err := readTranscript(t, m, args)
			if err != nil || len(p.Items) == 0 {
				t.Fatalf("%v: %d items, %v", args, len(p.Items), err)
			}
			if size > 1<<20+1<<10 {
				t.Errorf("%v: %d bytes", args, size)
			}
			for _, it := range p.Items {
				if long := strings.HasPrefix(it.ID, "i-") && strings.HasSuffix(it.ID, "0"); it.Truncated != long || len(it.Text) > 32<<10 || strings.ContainsRune(it.Text, '�') {
					t.Errorf("%s: cut is %t, %d bytes", it.ID, it.Truncated, len(it.Text))
				}
			}
			if direction == "before" {
				ids = append(p.ids(), ids...)
				if p.Before == "" {
					return ids
				}
				args["before"] = p.Before
			} else {
				ids = append(ids, p.ids()...)
				if p.After == "" {
					return ids
				}
				args["after"] = p.After
			}
		}
		t.Fatal("there is no end")
		return nil
	}
	if got := walk("before", map[string]any{"thread": "s-1", "limit": 200}); !slices.Equal(got, want) {
		t.Errorf("backwards: %v", got)
	}
	if got := walk("after", map[string]any{"thread": "s-1", "limit": 200, "after": "i-0"}); !slices.Equal(got, want[1:]) {
		t.Errorf("forwards: %v", got)
	}

	if _, _, err := readTranscript(t, m, map[string]any{"thread": "s-1", "before": "gone"}); plugin.ReadErrorCode(err) != pageapi.Changed {
		t.Errorf("before an item that is gone: %v", err)
	}
	last := map[string]any{"thread": "s-1", "limit": 1}
	before, _, _ := readTranscript(t, m, last)
	if again, _, _ := readTranscript(t, m, last); again.ETag != before.ETag {
		t.Errorf("another etag of the same page: %s and %s", before.ETag, again.ETag)
	}
	d.store.AppendItem("s-1", thread.Item{ID: "next", Kind: thread.KindAssistantText, Text: "more"})
	if after, _, _ := readTranscript(t, m, last); after.ETag == before.ETag {
		t.Error("the same etag of another page")
	}
}

// A subagent's conversation is asked for by its id in thread.agents, and the store finds its
// items by the call that started it.
func TestTranscriptOfASubagent(t *testing.T) {
	d := threadDeps()
	d.store.Put(thread.Thread{ID: "s-1", AgentRuns: []thread.AgentRun{{ID: "a1", ToolUseID: "toolu_1"}, {ID: "a2"}}})
	d.store.PutItems("s-1",
		thread.Item{ID: "own", Kind: thread.KindAssistantText, Text: "mine"},
		thread.Item{ID: "its", Kind: thread.KindAssistantText, Text: "the subagent's", ParentToolUseID: "toolu_1"},
	)
	m := manager(t, d.Deps)
	for _, tc := range []struct {
		agent string
		want  []string
	}{{"", []string{"own"}}, {"a1", []string{"its"}}, {"a2", nil}} {
		p, _, err := readTranscript(t, m, map[string]any{"thread": "s-1", "agent": tc.agent})
		if err != nil || !slices.Equal(p.ids(), tc.want) {
			t.Errorf("agent %q: %v %v, want %v", tc.agent, p.ids(), err, tc.want)
		}
	}
	if _, _, err := readTranscript(t, m, map[string]any{"thread": "s-1", "agent": "toolu_1"}); plugin.ReadErrorCode(err) != pageapi.NotFound {
		t.Errorf("by the call's id: %v", err)
	}
}

// What a tool was given and returned can be whole files. A page has the start of them, and
// the one item has all.
func TestTranscriptItemWhole(t *testing.T) {
	d := threadDeps()
	d.store.Put(thread.Thread{ID: "s-1"})
	long := strings.Repeat("x", 3<<20)
	d.store.PutItems("s-1", thread.Item{ID: "tool", Kind: thread.KindToolCall, Tool: &thread.ToolCall{ToolUseID: "tool", Name: "Read", Status: thread.ToolDone, InputJSON: `{}`, Output: long, ResultJSON: `{"a":1}`}})
	m := manager(t, d.Deps)
	type item struct {
		Truncated bool
		Tool      struct {
			Output, Result string
			HasResult      bool
		}
	}
	var page struct{ Items []item }
	v := m.ReadArtifactResource(t.Context(), "thread.read", `{"thread":"s-1"}`)
	if err := json.Unmarshal(v.Data, &page); err != nil {
		t.Fatal(err, v.Err)
	}
	if it := page.Items[0]; !it.Truncated || len(it.Tool.Output) != 4<<10 || it.Tool.Result != "" || !it.Tool.HasResult {
		t.Errorf("in a page: cut %t, %d bytes, result %q", it.Truncated, len(it.Tool.Output), it.Tool.Result)
	}
	// All of it is over the limit of one value, so what is needed is selected.
	if v := m.ReadArtifactResource(t.Context(), "thread.read", `{"thread":"s-1","item":"tool"}`); plugin.ReadErrorCode(v.Err) != pageapi.TooLarge {
		t.Errorf("3 MiB in one value: %v", v.Err)
	}
	var one struct{ Items []item }
	v = m.ReadArtifactResource(t.Context(), "thread.read", `{"thread":"s-1","item":"tool"}`, "items.truncated", "items.tool.result")
	if err := json.Unmarshal(v.Data, &one); err != nil || len(one.Items) != 1 {
		t.Fatal(err, v.Err, string(v.Data))
	}
	if whole := one.Items[0]; whole.Truncated || whole.Tool.Result != `{"a":1}` {
		t.Errorf("the item: %s", v.Data)
	}
}

// A page that watches a conversation while Claude writes has a value at most every 100 ms,
// and the whole text at the end.
func TestTranscriptWhileClaudeWrites(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := threadDeps()
		d.store.Put(thread.Thread{ID: "s-1"})
		d.store.PutItems("s-1", thread.Item{ID: "text", Kind: thread.KindAssistantText, Streaming: true})
		m := manager(t, d.Deps)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		values, err := m.WatchData(ctx, plugin.DataCall{Resource: "thread.read", Args: `{"thread":"s-1"}`})
		if err != nil {
			t.Fatal(err)
		}
		<-values
		var got int
		var last transcriptPage
		done := make(chan struct{})
		go func() {
			defer close(done)
			for v := range values {
				got++
				last = transcriptPage{}
				_ = json.Unmarshal(v.Data, &last)
			}
		}()
		for range 500 { // 5 s
			d.store.AppendText("s-1", "a")
			time.Sleep(10 * time.Millisecond)
		}
		time.Sleep(time.Second)
		cancel()
		<-done
		if got < 45 || got > 52 {
			t.Errorf("%d values in 5 seconds", got)
		}
		if len(last.Items) != 1 || len(last.Items[0].Text) != 500 {
			t.Errorf("the last value is %+v", last)
		}
	})
}

// The app does not tell how an MCP server is set up. An error can quote it.
func TestMCPErrorsHaveNoCredentials(t *testing.T) {
	d := threadDeps()
	d.store.Put(thread.Thread{ID: "s-1"})
	m := manager(t, d.Deps)
	for text, want := range map[string]string{
		"spawn npx ENOENT":                                         "spawn npx ENOENT",
		"connect ECONNREFUSED 127.0.0.1:3000":                      "connect ECONNREFUSED 127.0.0.1:3000",
		"GET https://mcp.example.com/sse: 401":                     "GET https://mcp.example.com/sse: 401",
		"GET https://me:hunter2@mcp.example.com/sse?k=hunter2#h 1": "GET https://mcp.example.com/sse… 1",
		`fetch "wss://x.example/a?token=hunter2" failed`:           `fetch "wss://x.example/a…" failed`,
		"sent Authorization: Bearer hunter2, got 403":              "sent Authorization: Bearer …, got 403",
		"authorization: basic aHVudGVyMg==":                        "authorization: basic …",
		"env API_KEY=hunter2 npx server":                           "env API_KEY=… npx server",
		`{"x-api-key": "hunter2", "a": 1}`:                         `{"x-api-key": "…", "a": 1}`,
		"GITHUB_TOKEN: hunter2":                                    "GITHUB_TOKEN: …",
		"postgres://u:hunter2@db/x":                                "postgres://db/x…",
	} {
		d.store.PutMcp("s-1", &thread.McpStatus{Servers: []thread.McpServer{{Name: "a", Error: text}}})
		var got pageapi.ThreadMCPStatus
		v := m.ReadArtifactResource(t.Context(), "mcp.list", `{"thread":"s-1"}`)
		if err := json.Unmarshal(v.Data, &got); err != nil {
			t.Fatal(err, v.Err)
		}
		if got.Items[0].Error != want {
			t.Errorf("%q: %q, want %q", text, got.Items[0].Error, want)
		}
		if strings.Contains(string(v.Data), "hunter2") {
			t.Errorf("%q is in %s", "hunter2", v.Data)
		}
	}
}

// The arguments that the declaration cannot check.
func TestWrongThreadArguments(t *testing.T) {
	d := threadDeps()
	d.store.Put(thread.Thread{ID: "s-1"})
	m := manager(t, d.Deps)
	for op, args := range map[string][]string{
		"thread.read": {
			`{}`, `{"thread":" "}`, `{"thread":"s-1","limit":0}`, `{"thread":"s-1","limit":201}`, `{"thread":"s-1","before":"a","after":"b"}`, `{"thread":"s-1","kinds":["text"]}`,
			`{"thread":"","item":"a"}`, `{"thread":"s-1","item":"a","before":"b"}`, `{"thread":"s-1","item":"a","kinds":["user-message"]}`, `{"thread":"s-1","itemId":"a"}`,
		},
		"usage.get":                 {`{"agent":"a"}`, `{"from":"yesterday"}`, `{"to":"2026-13-01"}`, `{"from":"2026-10-02","to":"2026-10-01"}`, `{"all":true,"thread":"s-1"}`},
		"thread.agents":             {`{}`},
		"mcp.list":                  {`{}`},
		"thread.search":             {`{}`, `{"query":"  "}`, `{"query":"a","limit":501}`, `{"role":"user","children":"include"}`},
		"thread.list":               {`{"report":"shipped"}`, `{"removed":"all"}`},
		"thread.placement":          {`{"projects":[]}`},
		"thread.pull-request-owner": {`{"id":"s-1","repo":"nowhere","number":1}`, `{"id":"s-1","repo":"o/r","number":0}`},
	} {
		for _, raw := range args {
			if v := m.ReadArtifactResource(t.Context(), op, raw); plugin.ReadErrorCode(v.Err) != pageapi.Invalid || v.Data != nil {
				t.Errorf("%s %s: %s %v", op, raw, v.Data, v.Err)
			}
		}
	}
	for op, args := range map[string]string{
		"thread.read": `{"thread":"s-9"}`, "thread.read ": `{"thread":"s-1","item":"gone"}`, "thread.agents": `{"thread":"s-9"}`, "usage.get": `{"thread":"s-9"}`,
		"thread.list": `{"thread":["s-9"]}`, "mcp.list": `{"thread":"s-9"}`, "worktree.list": `{"thread":"s-9"}`,
	} {
		if v := m.ReadArtifactResource(t.Context(), strings.TrimSpace(op), args); plugin.ReadErrorCode(v.Err) != pageapi.NotFound { // two of thread.read
			t.Errorf("%s %s: %s %v", op, args, v.Data, v.Err)
		}
	}
}

// Each declared enum has the words that the app has, but for the one that says nothing.
func TestThreadWords(t *testing.T) {
	for name, words := range map[string][]string{
		"PermissionMode": pageapi.PermissionMode("").Values(), "LinkedPullRequestRole": pageapi.LinkedPullRequestRole("").Values(),
		"ThreadSetupPhase": pageapi.ThreadSetupPhase("").Values(), "ThreadSetupStepKind": pageapi.ThreadSetupStepKind("").Values(),
		"ThreadSetupStepStatus": pageapi.ThreadSetupStepState("").Values(), "ThreadReportStatus": pageapi.ThreadReportStatus("").Values(),
		"MessageOrigin": pageapi.MessageOrigin("").Values(), "ThreadRelation": pageapi.ThreadRelation("").Values(), "ReplyMark": pageapi.ReplyMark("").Values(),
		"MessageDelivery": pageapi.MessageDelivery("").Values(), "ToolCallStatus": pageapi.ToolCallState("").Values(),
		"ThreadRequestState": pageapi.ThreadRequestState("").Values(), "ThreadAgentStatus": pageapi.ThreadAgentState("").Values(),
		"ThreadSubscriptionTarget": pageapi.WaitTargetKind("").Values(), "ThreadSubscriptionCondition": pageapi.ThreadSubscriptionCondition("").Values(),
		"McpServerStatus": pageapi.MCPServerState("").Values(), "SearchSpeaker": pageapi.SearchSpeaker("").Values(),
	} {
		d, err := protoregistry.GlobalFiles.FindDescriptorByName(protoreflect.FullName("codefoundry.v1." + name))
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		var all []string
		enum := d.(protoreflect.EnumDescriptor)
		for i := 1; i < enum.Values().Len(); i++ {
			all = append(all, publicvalue.Of(dynamicpb.NewEnumType(enum).New(enum.Values().Get(i).Number())))
		}
		slices.Sort(all)
		slices.Sort(words)
		if !slices.Equal(all, words) {
			t.Errorf("%s: the app has %v, a page %v", name, all, words)
		}
	}
}

// changingSearch finds the thread under another name each time it is asked.
type changingSearch struct {
	commandtest.Thread
	asked int
}

func (s *changingSearch) Search(context.Context, *connect.Request[v1.SearchThreadsRequest]) (*connect.Response[v1.SearchThreadsResponse], error) {
	s.asked++
	return connect.NewResponse(&v1.SearchThreadsResponse{TotalNames: 1, Threads: []*v1.SearchThreadName{{ThreadId: "s-1", Name: fmt.Sprintf("found %d", s.asked)}}}), nil
}

// searchedBy reads threads, and searches them with the search it is given.
type searchedBy struct {
	pageop.ThreadReads
	search *changingSearch
}

func (s searchedBy) Search(ctx context.Context, q *connect.Request[v1.SearchThreadsRequest]) (*connect.Response[v1.SearchThreadsResponse], error) {
	return s.search.Search(ctx, q)
}

// thread search searches once, and its text and --json show that one search's threads, as
// thread.search reads them.
func TestThreadSearchCommandSearchesOnce(t *testing.T) {
	search := &changingSearch{}
	d := threadDeps()
	d.Thread = searchedBy{d.Thread, search}
	r := command.NewRegistry()
	r.SetData(api.NewData(manager(t, d.Deps)))
	if err := command.RegisterThreadLifecycle(r, search, &commandtest.Emitter{}); err != nil {
		t.Fatal(err)
	}
	res, err := r.Invoke(t.Context(), command.Context{}, "thread.search", map[string]string{"query": "found"})
	if err != nil {
		t.Fatal(err)
	}
	got, ok := res.JSON.(pageapi.ThreadSearchResult)
	if search.asked != 1 || !strings.Contains(res.Message, "found 1") || !ok || len(got.Threads.Items) != 1 || got.Threads.Items[0].Name != "found 1" {
		t.Errorf("searched %d times; text %q, --json %+v", search.asked, res.Message, res.JSON)
	}
	search.asked = 0 // the read finds what the command found
	equal(t, "as thread.search reads it", got, read[pageapi.ThreadSearchResult](t, manager(t, d.Deps), "thread.search", `{"query":"found"}`))
}

// thread list with one thread prints it as thread.list reads it, and its text is what the
// thread's own answer says.
func TestThreadListOneCommandIsTheRead(t *testing.T) {
	d := threadDeps()
	// Not the clock: json.Marshal writes .05 where the CLI writes .050.
	now := time.Date(2026, 12, 1, 9, 30, 0, 123_000_000, time.UTC)
	d.store.Put(thread.Thread{
		ID: "s-1", Name: "fix", State: thread.StateConnected, Status: thread.StatusBusy, StatusReason: "Bash", Labels: []string{"api"},
		Branch: "fix/one", CreatedAt: now, LastActivityAt: now, BudgetUSD: 5,
		Report: thread.Report{Status: thread.ReportDone, Summary: "done", At: now},
	})
	r := command.NewRegistry()
	m := manager(t, d.Deps)
	r.SetData(api.NewData(m))
	if err := command.RegisterThreadList(r, command.ThreadListDeps{Thread: d.Thread.(command.ThreadBackend), Project: &commandtest.Project{}}); err != nil {
		t.Fatal(err)
	}
	res, err := r.Invoke(t.Context(), command.Context{}, "thread.list", map[string]string{"thread": "s-1"})
	if err != nil {
		t.Fatal(err)
	}
	got, ok := res.JSON.(pageapi.ThreadListResult)
	if !ok || !strings.Contains(res.Message, "report: done: done") {
		t.Fatalf("text %q, --json %T", res.Message, res.JSON)
	}
	gotJSON, _ := publicrecord.Encode(got, "threads") // as the CLI prints it
	readJSON, _ := json.Marshal(read[pageapi.ThreadListResult](t, m, "thread.list", `{"thread":["s-1"]}`))
	if string(gotJSON) != string(readJSON) {
		t.Errorf("--json\n%s\nthread.list reads\n%s", gotJSON, readJSON)
	}
}
