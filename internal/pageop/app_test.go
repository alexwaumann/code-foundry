package pageop_test

import (
	"context"
	"encoding/json"
	"reflect"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/netpath"
	"github.com/alexwaumann/code-foundry/internal/netpath/netpathtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/store/backdrop"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// filled are the app's services, each answer with a value in every field. They count what they
// are asked.
type filled struct {
	n     int
	mu    sync.Mutex
	calls map[string]int
}

func fill[T any, M interface {
	*T
	proto.Message
}](f *filled, name string) (*connect.Response[T], error) {
	return connect.NewResponse(filledOne[T, M](f, name)), nil
}

// filledOne is fill for a method that is no RPC.
func filledOne[T any, M interface {
	*T
	proto.Message
}](f *filled, name string) *T {
	f.count(name)
	return plugintest.Fill(M(new(T)), f.n)
}

func (f *filled) count(name string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.calls == nil {
		f.calls = map[string]int{}
	}
	f.calls[name]++
}

func (f *filled) take(name string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := f.calls[name]
	delete(f.calls, name)
	return n
}

type filledSettings struct {
	codefoundryv1connect.UnimplementedSettingsServiceHandler
	*filled
}

func (s filledSettings) Get(context.Context) (*v1.SettingsSnapshot, error) {
	return filledOne[v1.SettingsSnapshot](s.filled, "settings"), nil
}

func (s filledSettings) GetSchema(context.Context, *connect.Request[v1.GetSettingsSchemaRequest]) (*connect.Response[v1.GetSettingsSchemaResponse], error) {
	return fill[v1.GetSettingsSchemaResponse](s.filled, "schema")
}

func (s filledSettings) ListBackdrops(context.Context, *connect.Request[v1.ListBackdropsRequest]) (*connect.Response[v1.ListBackdropsResponse], error) {
	return fill[v1.ListBackdropsResponse](s.filled, "backdrops")
}

type filledUpdate struct {
	codefoundryv1connect.UnimplementedUpdateServiceHandler
	*filled
}

func (u filledUpdate) Get(context.Context, *connect.Request[v1.GetUpdateStatusRequest]) (*connect.Response[v1.GetUpdateStatusResponse], error) {
	return fill[v1.GetUpdateStatusResponse](u.filled, "update")
}

type filledNotification struct{ *filled }

func (n filledNotification) List(bool) (*v1.NotificationSnapshot, []*v1.Notification) {
	return filledOne[v1.NotificationSnapshot](n.filled, "notifications"), []*v1.Notification{plugintest.Fill(&v1.Notification{}, n.n)}
}

type filledSkill struct {
	codefoundryv1connect.UnimplementedSkillServiceHandler
	*filled
}

func (s filledSkill) Installed(context.Context, *connect.Request[v1.ListInstalledSkillsRequest]) (*connect.Response[v1.ListInstalledSkillsResponse], error) {
	return fill[v1.ListInstalledSkillsResponse](s.filled, "installed skills")
}

func (s filledSkill) Registries(context.Context, *connect.Request[v1.ListSkillRegistriesRequest]) (*connect.Response[v1.ListSkillRegistriesResponse], error) {
	return fill[v1.ListSkillRegistriesResponse](s.filled, "marketplaces")
}

func (s filledSkill) Search(context.Context, *connect.Request[v1.SearchSkillsRequest]) (*connect.Response[v1.SearchSkillsResponse], error) {
	return fill[v1.SearchSkillsResponse](s.filled, "skill search")
}

// askedSkill keeps the search it was asked for.
type askedSkill struct {
	codefoundryv1connect.UnimplementedSkillServiceHandler
	asked *v1.SearchSkillsRequest
}

func (s *askedSkill) Registries(context.Context, *connect.Request[v1.ListSkillRegistriesRequest]) (*connect.Response[v1.ListSkillRegistriesResponse], error) {
	return connect.NewResponse(&v1.ListSkillRegistriesResponse{}), nil
}

func (s *askedSkill) Search(_ context.Context, req *connect.Request[v1.SearchSkillsRequest]) (*connect.Response[v1.SearchSkillsResponse], error) {
	s.asked = req.Msg
	return connect.NewResponse(&v1.SearchSkillsResponse{}), nil
}

// The kind and the tier of a search reach the store, which does not know the page's words.
func TestSkillSearchFilters(t *testing.T) {
	s, d := &askedSkill{}, deps()
	d.Skill = s
	if got := manager(t, d).ReadArtifactResource(t.Context(), "skill.search", `{"kind":"plugin","tier":"community"}`); got.Err != nil {
		t.Fatal(got.Err)
	}
	if s.asked.GetKind() != v1.SkillKind_SKILL_KIND_PLUGIN || s.asked.GetTier() != v1.SkillTier_SKILL_TIER_COMMUNITY {
		t.Errorf("asked for %v", s.asked)
	}
}

type filledPlugin struct {
	codefoundryv1connect.UnimplementedPluginServiceHandler
	*filled
}

func (p filledPlugin) List(context.Context, *connect.Request[v1.ListPluginsRequest]) (*connect.Response[v1.ListPluginsResponse], error) {
	return fill[v1.ListPluginsResponse](p.filled, "plugins")
}

func (p filledPlugin) Browse(context.Context, *connect.Request[v1.BrowsePluginsRequest]) (*connect.Response[v1.BrowsePluginsResponse], error) {
	return fill[v1.BrowsePluginsResponse](p.filled, "registries")
}

func (p filledPlugin) Environment(context.Context, *connect.Request[v1.PluginEnvironmentRequest]) (*connect.Response[v1.PluginEnvironmentResponse], error) {
	return fill[v1.PluginEnvironmentResponse](p.filled, "environments")
}

type filledHealth struct {
	codefoundryv1connect.UnimplementedHealthServiceHandler
	*filled
}

func (h filledHealth) Version(context.Context, *connect.Request[v1.VersionRequest]) (*connect.Response[v1.VersionResponse], error) {
	return fill[v1.VersionResponse](h.filled, "version")
}

// countedThread is a thread service with one thread. A filled one has no end: a thread's items
// have items.
type countedThread struct {
	pageop.ThreadReads
	*filled
}

func (t countedThread) List(context.Context, *connect.Request[v1.ListThreadsRequest]) (*connect.Response[v1.ListThreadsResponse], error) {
	t.count("threads")
	return connect.NewResponse(&v1.ListThreadsResponse{Threads: []*v1.Thread{{Id: "t"}}}), nil
}

func (t countedThread) Get(ctx context.Context, id string, withDetail bool) (*v1.Thread, error) {
	t.count("thread")
	return &v1.Thread{Id: "t"}, nil
}

// filledDeps are deps() with those services.
func filledDeps(f *filled) pageop.Deps {
	d := deps()
	d.Settings, d.Update, d.Notification = filledSettings{filled: f}, filledUpdate{filled: f}, filledNotification{filled: f}
	d.Skill, d.Health, d.Thread = filledSkill{filled: f}, filledHealth{filled: f}, countedThread{filled: f}
	d.Plugins = func() pageop.Plugins {
		return pageop.Plugins{PluginServiceHandler: filledPlugin{filled: f}, Store: plugintest.New(d.Bus)}
	}
	return d
}

// A record that is made from a message has all that is declared: a field with another name or
// type than the message's would stay empty. That none of the message's is missing is
// TestEveryFieldIsPublic's.
func TestSameFields(t *testing.T) {
	for _, op := range []pageapi.Operation{
		pageapi.PluginList.Operation, pageapi.PluginSearch.Operation, pageapi.SkillList.Operation,
		pageapi.SkillSearch.Operation,
	} {
		for n := range 12 {
			m := manager(t, filledDeps(&filled{n: n}))
			res := m.ReadArtifactResource(t.Context(), op.Name, "{}")
			if res.Err != nil {
				t.Fatalf("%s: %v", op.Name, res.Err)
			}
			if err := plugintest.CheckResult(op, res.Data, true); err != nil {
				t.Errorf("%d: %v", n, err)
				break
			}
		}
	}
}

// appWatches are watches of what the app's services tell, what each asks them, and the events
// of TestAppWatches after which it does.
var appWatches = []struct {
	op, args, asks string
	at             []string
}{
	{"settings.get", `{}`, "schema", append([]string{"a theme", "settings"}, pluginEvents...)},
	{"settings.get", `{"keys":["theme"]}`, "settings", append([]string{"a theme", "settings"}, pluginEvents...)},
	{"backdrop.list", `{}`, "backdrops", []string{"a backdrop"}},
	{"theme.list", `{}`, "settings", themeEvents},
	{"theme.list", `{"theme":"demo"}`, "settings", themeEvents},
	{"app.status", `{}`, "update", []string{"update"}},
	{"notification.list", `{}`, "notifications", []string{"a notification"}},
	{"skill.list", `{}`, "installed skills", []string{"skills"}},
	{"skill.search", `{"query":"a"}`, "skill search", []string{"skills"}},
	{"skill.search", `{"query":"a"}`, "marketplaces", []string{"skills"}},
	{"plugin.list", `{}`, "plugins", append([]string{"a plugin environment"}, pluginEvents...)},
	{"plugin.list", `{}`, "environments", append([]string{"a plugin environment"}, pluginEvents...)},
	{"plugin.list", `{"plugin":"demo"}`, "plugins", []string{"a plugin environment", "the plugin", "the plugin removed"}},
	{"plugin.search", `{}`, "registries", append([]string{"a registry"}, pluginEvents...)},
}

var (
	pluginEvents = []string{"another plugin", "the plugin", "the plugin removed"}
	themeEvents  = []string{"a theme", "settings"}
)

// Each watch reads again at the events that can change what it gives, and at no other. After a
// burst it reads once more, however many events there were.
func TestAppWatches(t *testing.T) {
	events := map[string]func(*bus.Bus) int{
		"settings":             publish(settings.Changed{}),
		"a backdrop":           publish(backdrop.Changed{}),
		"a theme":              publish(usertheme.Changed{}),
		"update":               publish(update.Event{}),
		"a notification":       publish[notification.Event](notification.Changed{}),
		"skills":               publish[skill.Event](skill.Changed{}),
		"the plugin":           publish[plugin.Event](plugin.Changed{Plugin: plugin.Plugin{Name: "demo"}}),
		"the plugin removed":   publish[plugin.Event](plugin.Removed{Name: "demo"}),
		"another plugin":       publish[plugin.Event](plugin.Changed{Plugin: plugin.Plugin{Name: "other"}}),
		"a plugin environment": publish[plugin.Event](plugin.EnvironmentChanged{Plugin: "other"}),
		"a registry":           publish[plugin.Event](plugin.RegistryChanged{}),
		"a download":           publish[plugin.Event](plugin.InstallProgress{Ref: "other"}),
		"the thread":           publish[thread.Event](thread.Updated{Thread: thread.Thread{ID: "t"}}),
		"another thread":       publish[thread.Event](thread.Updated{Thread: thread.Thread{ID: "u"}}),
		"a thread removed":     publish[thread.Event](thread.Removed{ID: "u"}),
	}
	for _, tc := range appWatches {
		t.Run(tc.op+" "+tc.args, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f := &filled{}
				d := filledDeps(f)
				m := manager(t, d)
				others := map[string]int{} // the plugin store listens itself
				for name, event := range events {
					others[name] = event(d.Bus)
				}
				ctx, leave := context.WithCancel(t.Context())
				defer leave()
				if _, err := m.WatchData(ctx, plugin.DataCall{Resource: tc.op, Args: tc.args}); err != nil {
					t.Fatal(err)
				}
				want := func(when string, least, most int) {
					t.Helper()
					synctest.Wait()
					time.Sleep(2 * time.Second) // what is read at most so often has been
					synctest.Wait()
					if got := f.take(tc.asks); got < least || got > most {
						t.Errorf("%s: %d reads, want %d to %d", when, got, least, most)
					}
				}
				want("at first", 1, 1)
				for name, event := range events {
					event(d.Bus)
					n := map[bool]int{true: 1}[slices.Contains(tc.at, name)]
					want("after "+name, n, n)
				}
				for range 50 {
					events[tc.at[0]](d.Bus)
				}
				want("after a burst", 1, 50)
				leave()
				synctest.Wait()
				for name, event := range events {
					if n := event(d.Bus); n != others[name] {
						t.Errorf("%d listen for %s after the page left, want %d", n, name, others[name])
					}
				}
			})
		})
	}
}

// app.status follows the windows: one that opens or closes, also beside another, and one that
// comes to the front.
func TestAppStatusFollowsTheWindows(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := filledDeps(&filled{})
		var (
			mu      sync.Mutex
			st      presence.State
			windows int
			tell    func()
		)
		d.App = &pageop.AppProcess{
			PID:      7,
			Presence: func() presence.State { mu.Lock(); defer mu.Unlock(); return st },
			Windows:  func() int { mu.Lock(); defer mu.Unlock(); return windows },
			WindowsChanged: func(fn func()) func() {
				mu.Lock()
				defer mu.Unlock()
				tell = fn
				return func() { mu.Lock(); defer mu.Unlock(); tell = nil }
			},
		}
		m := manager(t, d)
		next := following(t, m, "app.status", `{}`, "daemon.pid", "window")
		equal(t, "no window", next(), `{"daemon":{"pid":7},"window":{"state":"none","attended":false,"windows":0}}`)
		change := func(s presence.State, n int) {
			mu.Lock()
			st, windows = s, n
			fn := tell
			mu.Unlock()
			fn()
		}
		change(presence.State{Kind: presence.Foreground, Attended: true}, 1)
		equal(t, "one in front", next(), `{"daemon":{"pid":7},"window":{"state":"foreground","attended":true,"windows":1}}`)
		change(presence.State{Kind: presence.Foreground, Attended: true}, 2)
		equal(t, "a second", next(), `{"daemon":{"pid":7},"window":{"state":"foreground","attended":true,"windows":2}}`)
	})
}

// app.status says whether the Mac is online, nothing before macOS answered, and its watch
// follows the Mac going offline and back.
func TestAppStatusFollowsTheNetwork(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := filledDeps(&filled{})
		net := netpathtest.New(netpath.Unknown)
		d.App = &pageop.AppProcess{PID: 7, Network: net}
		m := manager(t, d)
		next := following(t, m, "app.status", `{}`, "daemon.pid", "network")
		equal(t, "before macOS answered", next(), `{"daemon":{"pid":7}}`)
		net.Set(netpath.Online)
		equal(t, "online", next(), `{"daemon":{"pid":7},"network":"online"}`)
		net.Set(netpath.Offline)
		equal(t, "offline", next(), `{"daemon":{"pid":7},"network":"offline"}`)
	})
}

// value is what a watch or a read gave, as the declared type.
func value[T any](t *testing.T, res plugin.ResourceSnapshot) (out T) {
	t.Helper()
	if res.Err != nil {
		t.Fatal(told(res))
	}
	if err := json.Unmarshal(res.Data, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// read is one read of a manager's operation, as the declared type.
func read[T any](t *testing.T, m *plugin.Manager, op, args string) T {
	t.Helper()
	return value[T](t, m.ReadArtifactResource(t.Context(), op, args))
}

// following is a watch that a test asks what it got since the last time.
func following(t *testing.T, m *plugin.Manager, op, args string, fields ...string) (next func() string) {
	t.Helper()
	ch, err := m.WatchData(t.Context(), plugin.DataCall{Resource: op, Args: args, Select: fields})
	if err != nil {
		t.Fatal(err)
	}
	return func() string {
		synctest.Wait()
		time.Sleep(2 * time.Second)
		synctest.Wait()
		select {
		case res := <-ch:
			return told(res)
		default:
			return ""
		}
	}
}

func equal[T any](t *testing.T, what string, got, want T) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s:\n got %+v\nwant %+v", what, got, want)
	}
}
