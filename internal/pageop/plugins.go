package pageop

import (
	"context"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PluginList, pluginList{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PluginLogs, pluginLogs{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PluginSearch, pluginSearch{d}) })
}

// Plugins is the plugin store, as the app's windows ask it and itself.
type Plugins struct {
	PluginService
	Store PluginStore
}

// PluginService is what the app's plugin service answers (*api.Plugin), which no RPC serves:
// these reads are the way to it.
type PluginService interface {
	List(context.Context, *connect.Request[v1.ListPluginsRequest]) (*connect.Response[v1.ListPluginsResponse], error)
	Logs(context.Context, *connect.Request[v1.PluginLogsRequest]) (*connect.Response[v1.PluginLogsResponse], error)
	Environment(context.Context, *connect.Request[v1.PluginEnvironmentRequest]) (*connect.Response[v1.PluginEnvironmentResponse], error)
	Browse(context.Context, *connect.Request[v1.BrowsePluginsRequest]) (*connect.Response[v1.BrowsePluginsResponse], error)
}

// PluginStore is what the service does not tell a reader (*plugin.Manager).
type PluginStore interface {
	FollowLogs(ctx context.Context, name string, n int) (<-chan plugin.LogLine, error)
	// Menu is what a thread's (menu thread, item its id) or a pull request's menu (pr,
	// owner/name#123) offers of the plugins' commands.
	Menu(menu pageapi.PluginMenu, item string) []pageapi.Command
}

// installedChanged is the events after which the installed plugins, or the one called name,
// can be another.
func installedChanged(name string) func(plugin.Event) bool {
	return func(e plugin.Event) bool {
		switch e := e.(type) {
		case plugin.Changed:
			return name == "" || e.Plugin.Name == name
		case plugin.Removed:
			return name == "" || e.Name == name
		}
		return false
	}
}

// installed is the installed plugins as the app's windows have them.
func (d Deps) installed(ctx context.Context) (*v1.ListPluginsResponse, error) {
	return answer(d.Plugins().List(ctx, connect.NewRequest(&v1.ListPluginsRequest{})))
}

// pluginList is the installed plugins, or one of them. Its parts cost apart: the plugins are the
// store's snapshot, and what they add to the environment of new threads is read from what each
// pushed, and changes when one pushes. Only who selects the environment, or everything, reads it
// and is woken by it (plugin.Parted).
type pluginList struct{ Deps }

// The part of plugin.list without the environment, the whole of it being "".
const pluginPartPlugins = "plugins"

// Normalize: no plugin is every plugin, and a name of spaces names none.
func (pluginList) Normalize(a *pageapi.PluginListArgs) error {
	if a.Plugin == "" {
		return nil
	}
	return normalizePlugin(&a.Plugin)
}

// normalizePlugin trims the name of a plugin that is required.
func normalizePlugin(name *string) error {
	if *name = strings.TrimSpace(*name); *name == "" {
		return pageapi.Errorf(pageapi.Invalid, "expected a plugin's name")
	}
	return nil
}

// Part is the plugins alone for fields that leave out the environment, and else the whole.
func (pluginList) Part(fields []string) string {
	if len(fields) == 0 {
		return ""
	}
	for _, f := range fields {
		if f == "items" || f == "items.environment" || strings.HasPrefix(f, "items.environment.") {
			return ""
		}
	}
	return pluginPartPlugins
}

func (p pluginList) Read(ctx context.Context, a pageapi.PluginListArgs) (pageapi.Plugins, error) {
	return p.ReadPart(ctx, a, "")
}

func (p pluginList) ReadPart(ctx context.Context, a pageapi.PluginListArgs, part string) (out pageapi.Plugins, err error) {
	res, err := p.installed(ctx)
	if err != nil {
		return out, err
	}
	out.PluginsDir, out.DataDir = res.GetPluginsDir(), res.GetDataDir()
	out.Items = []pageapi.PluginDetails{}
	for _, m := range res.GetPlugins() {
		if a.Plugin != "" && m.GetName() != a.Plugin {
			continue
		}
		d, err := pluginDetails(m)
		if err != nil {
			return pageapi.Plugins{}, err
		}
		out.Items = append(out.Items, d)
	}
	if a.Plugin != "" && len(out.Items) == 0 {
		return out, notFound("plugin", a.Plugin)
	}
	if part == pluginPartPlugins {
		return out, nil
	}
	envs, err := p.environments(ctx, a.Plugin)
	if err != nil {
		return pageapi.Plugins{}, err
	}
	for i := range out.Items {
		if e, ok := envs[out.Items[i].Name]; ok {
			out.Items[i].Environment = &e
		}
	}
	return out, nil
}

func (p pluginList) Changes(a pageapi.PluginListArgs) []plugin.Change {
	return p.ChangesPart(a, "")
}

func (p pluginList) ChangesPart(a pageapi.PluginListArgs, part string) []plugin.Change {
	if part == pluginPartPlugins {
		return []plugin.Change{plugin.On(p.Bus, installedChanged(a.Plugin))}
	}
	// Whose is first changes what another one's comes to, so every plugin's push counts.
	return []plugin.Change{plugin.On(p.Bus, func(e plugin.Event) bool {
		_, pushed := e.(plugin.EnvironmentChanged)
		return pushed || installedChanged(a.Plugin)(e)
	})}
}

// environments are what plugins add to the environment of new threads, by plugin: one's, or
// every one's for "". Of the variables they have the names alone: a value can be a token.
func (p pluginList) environments(ctx context.Context, name string) (map[string]pageapi.PluginEnvironment, error) {
	res, err := answer(p.Plugins().Environment(ctx, connect.NewRequest(&v1.PluginEnvironmentRequest{Name: name})))
	if err != nil {
		return nil, noPlugin(err, name)
	}
	items, err := allSameFields[pageapi.PluginEnvironment](res.GetEnvironments())
	if err != nil {
		return nil, err
	}
	out := make(map[string]pageapi.PluginEnvironment, len(items))
	for i, e := range res.GetEnvironments() {
		items[i].Variables = []string{}
		for _, v := range e.GetEnv() {
			items[i].Variables = append(items[i].Variables, v.GetKey())
		}
		out[items[i].Plugin] = items[i]
	}
	return out, nil
}

// pluginDetails is a plugin as a page has it: the message's fields, error for its lastError,
// and endedAt for the last build's finishedAt, with its exit code, 0 too, once one ended.
func pluginDetails(m *v1.Plugin) (pageapi.PluginDetails, error) {
	out, err := sameFields[pageapi.PluginDetails](m)
	out.Error = m.GetLastError()
	if b, built := out.DevBuild, m.GetDevBuild(); b != nil {
		b.EndedAt, b.ExitCode = timeOf(built.GetFinishedAt()), nil
		if built.GetFinishedAt() != nil {
			code := built.GetExitCode()
			b.ExitCode = &code
		}
	}
	return out, err
}

// noPlugin is the service's failure, in the words of plugin.list if there is no such plugin.
func noPlugin(err error, name string) error {
	if plugin.ReadErrorCode(err) == pageapi.NotFound {
		return notFound("plugin", name)
	}
	return err
}

// pluginLogs is the end of a plugin's log, or a part further up.
type pluginLogs struct{ Deps }

const (
	defaultLogLines = 200
	maxLogLines     = plugin.DefaultLogTail
	// maxLogText keeps what one read gives below what a page may get at once. A line is at
	// most 8 KiB, and takes more as JSON.
	maxLogText = 512 << 10
)

func (pluginLogs) Normalize(a *pageapi.PluginLogsArgs) error {
	if err := checkLimit(&a.Limit, defaultLogLines, maxLogLines); err != nil {
		return err
	}
	if a.Before != "" && a.After != "" {
		return pageapi.Errorf(pageapi.Invalid, "before and after together: give one")
	}
	for _, cursor := range []string{a.Before, a.After} {
		if _, err := logCursor(cursor); err != nil {
			return err
		}
	}
	return normalizePlugin(&a.Plugin)
}

// logCursor is the seq of a line that a page's before or after names, 0 for none. It is the
// seq written out, which the page only gives back.
func logCursor(cursor string) (uint64, error) {
	if cursor == "" {
		return 0, nil
	}
	seq, err := strconv.ParseUint(cursor, 10, 64)
	if err != nil || seq == 0 {
		return 0, pageapi.Errorf(pageapi.Invalid, "%q is no before or after of plugin.logs", cursor)
	}
	return seq, nil
}

func (p pluginLogs) Read(ctx context.Context, a pageapi.PluginLogsArgs) (out pageapi.PluginLog, err error) {
	res, err := answer(p.Plugins().Logs(ctx, connect.NewRequest(&v1.PluginLogsRequest{Name: a.Plugin})))
	if err != nil {
		return out, noPlugin(err, a.Plugin)
	}
	lines := res.GetLines() // all that are in memory
	before, _ := logCursor(a.Before)
	after, _ := logCursor(a.After)
	// From after on, the first lines; else the last, before before when it is given.
	first, end := 0, len(lines)
	if before > 0 {
		end = sort.Search(len(lines), func(i int) bool { return lines[i].GetSeq() >= before })
	}
	if after > 0 {
		first = sort.Search(len(lines), func(i int) bool { return lines[i].GetSeq() > after })
	}
	text := 0
	if after > 0 {
		last := first
		for last < end && last-first < a.Limit {
			if text += len(lines[last].GetText()); text > maxLogText && last > first {
				break
			}
			last++
		}
		end = last
	} else {
		start := end
		for start > first && end-start < a.Limit {
			if text += len(lines[start-1].GetText()); text > maxLogText && start < end {
				break
			}
			start--
		}
		first = start
	}
	out = pageapi.PluginLog{Items: []pageapi.PluginLogLine{}, Path: res.GetPath()}
	for _, l := range lines[first:end] {
		out.Items = append(out.Items, pageapi.PluginLogLine{
			Seq: int32(l.GetSeq()), CreatedAt: timeOf(l.GetTime()), Source: closed[pageapi.PluginLogSource](l.GetSource()), Level: closed[pageapi.PluginLogLevel](l.GetLevel()), Text: l.GetText(),
		})
	}
	if first > 0 && first < end {
		out.Before = strconv.FormatUint(lines[first].GetSeq(), 10)
	}
	if end < len(lines) && first < end {
		out.After = strconv.FormatUint(lines[end-1].GetSeq(), 10)
	}
	return out, nil
}

func (p pluginLogs) Changes(a pageapi.PluginLogsArgs) []plugin.Change {
	return []plugin.Change{p.logged(a.Plugin)}
}

// logged is a change at every line of the plugin's log. The log comes and goes with the plugin,
// so it is followed anew when one of that name is installed.
func (p pluginLogs) logged(name string) plugin.Change {
	var follows atomic.Bool
	anew := make(chan struct{}, 1)
	again := func() {
		select {
		case anew <- struct{}{}:
		default:
		}
	}
	return plugin.Paced(calmly,
		plugin.From(func(ctx context.Context, changed func()) error {
			go func() {
				var lines <-chan plugin.LogLine // nil while there is no such plugin
				stop := func() {}
				defer func() { stop() }()
				for {
					select {
					case <-ctx.Done():
						return
					case _, ok := <-lines:
						if !ok {
							lines = nil
							follows.Store(false)
							continue
						}
						changed()
					case <-anew:
						plugin.Guard(ctx, func() {
							stop()
							follow, cancel := context.WithCancel(ctx)
							stop = cancel
							var err error
							// With the last line, so that one from before it is followed is a change too.
							if lines, err = p.Plugins().Store.FollowLogs(follow, name, 1); err != nil {
								lines = nil
							}
							follows.Store(lines != nil)
						})
					}
				}
			}()
			return nil
		}),
		plugin.Tracked(again, plugin.On(p.Bus, func(e plugin.Event) bool {
			removed, isRemoved := e.(plugin.Removed)
			if isRemoved && removed.Name == name || !follows.Load() && installedChanged(name)(e) {
				again()
				return true
			}
			return false
		})),
	)
}

// pluginSearch is what the registries offer.
type pluginSearch struct{ Deps }

func (pluginSearch) Normalize(a *pageapi.PluginSearchArgs) error {
	a.Query = strings.Join(strings.Fields(strings.ToLower(a.Query)), " ")
	return nil
}

func (p pluginSearch) Read(ctx context.Context, a pageapi.PluginSearchArgs) (out pageapi.PluginCatalog, err error) {
	// A watch gets what the registries bring when somebody reads them: asking at each of its reads
	// would be a poll of its own.
	res, err := answer(p.Plugins().Browse(ctx, connect.NewRequest(&v1.BrowsePluginsRequest{Refresh: a.Fresh && !plugin.Followed(ctx)})))
	if err != nil {
		return out, err
	}
	out.Platform = res.GetPlatform()
	if out.Registries, err = allSameFields[pageapi.PluginRegistry](res.GetRegistries()); err != nil {
		return out, err
	}
	entries, err := allSameFields[pageapi.PluginOffer](res.GetEntries())
	out.Entries = []pageapi.PluginOffer{}
	for i, e := range entries {
		// The message has the installed plugin whole: of it the offer says the version.
		e.InstalledVersion = res.GetEntries()[i].GetInstalled().GetVersion()
		if matchesWords(a.Query, e.Name, e.DisplayName, e.Description) {
			out.Entries = append(out.Entries, e)
		}
	}
	return out, err
}

// matchesWords reports whether every word of query, lower case, is in one of texts.
func matchesWords(query string, texts ...string) bool {
	all := strings.ToLower(strings.Join(texts, "\n"))
	for _, w := range strings.Fields(query) {
		if !strings.Contains(all, w) {
			return false
		}
	}
	return true
}

// Names: a fresh read is no answer for one that is not.
func (pluginSearch) Names(a pageapi.PluginSearchArgs) bool { return !a.Fresh }

func (p pluginSearch) Changes(pageapi.PluginSearchArgs) []plugin.Change {
	return []plugin.Change{plugin.Paced(time.Second, plugin.On(p.Bus, func(e plugin.Event) bool {
		_, read := e.(plugin.RegistryChanged)
		return read || installedChanged("")(e)
	}))}
}
