package pageop

import (
	"context"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PluginList, pluginList{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PluginGet, pluginGet{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PluginLogs, pluginLogs{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PluginEnvironments, pluginEnvironment{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PluginInstalls, pluginInstalls{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PluginBrowse, pluginBrowse{d}) })
}

// Plugins is the plugin store, as the app's windows ask it and itself.
type Plugins struct {
	codefoundryv1connect.PluginServiceHandler
	Store PluginStore
}

// PluginStore is what the service does not tell a reader (*plugin.Manager).
type PluginStore interface {
	FollowLogs(ctx context.Context, name string, n int) (<-chan plugin.LogLine, error)
	Installs() []plugin.Install
	// Menu is what a thread's (menu thread, item its id) or a pull request's menu (pull-request,
	// owner/name#123) offers of the plugins' commands.
	Menu(menu pageapi.PluginMenu, item string) []pageapi.PluginMenuGroup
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

// pluginList is the installed plugins.
type pluginList struct{ Deps }

func (pluginList) Normalize(*pageapi.None) error { return nil }

func (p pluginList) Read(ctx context.Context, _ pageapi.None) (out pageapi.Plugins, err error) {
	res, err := p.installed(ctx)
	if err != nil {
		return out, err
	}
	out.PluginsDir, out.DataDir = res.GetPluginsDir(), res.GetDataDir()
	out.Plugins = make([]pageapi.PluginDetails, len(res.GetPlugins()))
	for i, m := range res.GetPlugins() {
		if out.Plugins[i], err = pluginDetails(m); err != nil {
			return pageapi.Plugins{}, err
		}
	}
	return out, nil
}

func (p pluginList) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{plugin.On(p.Bus, installedChanged(""))}
}

// pluginGet is one of them.
type pluginGet struct{ Deps }

func (pluginGet) Normalize(a *pageapi.PluginArgs) error { return normalizePlugin(&a.Name) }

func normalizePlugin(name *string) error {
	if *name = strings.TrimSpace(*name); *name == "" {
		return pageapi.Errorf(pageapi.Invalid, "expected a plugin's name")
	}
	return nil
}

func (p pluginGet) Read(ctx context.Context, a pageapi.PluginArgs) (pageapi.PluginDetails, error) {
	res, err := p.installed(ctx)
	if err != nil {
		return pageapi.PluginDetails{}, err
	}
	i := slices.IndexFunc(res.GetPlugins(), func(x *v1.Plugin) bool { return x.GetName() == a.Name })
	if i < 0 {
		return pageapi.PluginDetails{}, notFound("plugin", a.Name)
	}
	return pluginDetails(res.GetPlugins()[i])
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

func (p pluginGet) Changes(a pageapi.PluginArgs) []plugin.Change {
	return []plugin.Change{plugin.On(p.Bus, installedChanged(a.Name))}
}

// noPlugin is the service's failure, in the words of plugin.get if there is no such plugin.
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
	return normalizePlugin(&a.Name)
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
	res, err := answer(p.Plugins().Logs(ctx, connect.NewRequest(&v1.PluginLogsRequest{Name: a.Name})))
	if err != nil {
		return out, noPlugin(err, a.Name)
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
			Seq: int32(l.GetSeq()), At: timeOf(l.GetTime()), Source: closed[pageapi.PluginLogSource](l.GetSource()), Level: closed[pageapi.PluginLogLevel](l.GetLevel()), Text: l.GetText(),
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
	return []plugin.Change{p.logged(a.Name)}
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

// pluginEnvironment is what plugins add to the environment of new threads.
type pluginEnvironment struct{ Deps }

func (pluginEnvironment) Normalize(a *pageapi.PluginEnvironmentArgs) error {
	a.Name = strings.TrimSpace(a.Name)
	return nil
}

func (p pluginEnvironment) Read(ctx context.Context, a pageapi.PluginEnvironmentArgs) (out pageapi.PluginEnvironmentList, err error) {
	res, err := answer(p.Plugins().Environment(ctx, connect.NewRequest(&v1.PluginEnvironmentRequest{Name: a.Name})))
	if err != nil {
		return out, noPlugin(err, a.Name)
	}
	if out.Environments, err = allSameFields[pageapi.PluginEnvironment](res.GetEnvironments()); err != nil {
		return out, err
	}
	for i, e := range res.GetEnvironments() {
		for _, v := range e.GetEnv() {
			out.Environments[i].Variables = append(out.Environments[i].Variables, v.GetKey())
		}
	}
	return out, nil
}

// Whose is first changes what another one's comes to, so every plugin's event counts.
func (p pluginEnvironment) Changes(pageapi.PluginEnvironmentArgs) []plugin.Change {
	return []plugin.Change{plugin.On(p.Bus, func(e plugin.Event) bool {
		_, pushed := e.(plugin.EnvironmentChanged)
		return pushed || installedChanged("")(e)
	})}
}

// pluginInstalls is the installs and updates of plugins.
type pluginInstalls struct{ Deps }

func (pluginInstalls) Normalize(*pageapi.None) error { return nil }

var installPhases = map[plugin.InstallPhase]v1.PluginInstallPhase{
	plugin.InstallResolving:   v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_RESOLVING,
	plugin.InstallDownloading: v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_DOWNLOADING,
	plugin.InstallVerifying:   v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_VERIFYING,
	plugin.InstallExtracting:  v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_EXTRACTING,
	plugin.InstallSwapping:    v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_INSTALLING,
	plugin.InstallDone:        v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_DONE,
	plugin.InstallFailed:      v1.PluginInstallPhase_PLUGIN_INSTALL_PHASE_FAILED,
}

func (p pluginInstalls) Read(context.Context, pageapi.None) (out pageapi.PluginInstallList, err error) {
	for _, i := range p.Plugins().Store.Installs() {
		out.Installs = append(out.Installs, pageapi.PluginInstall{
			Ref: i.Ref, Name: i.Name, Version: i.Version, Phase: named[pageapi.PluginInstallPhase](installPhases[i.Phase]),
			Message: withoutLogin(i.Message), Bytes: float64(i.Bytes), UpdatedAt: i.At,
		})
	}
	return out, nil
}

func (p pluginInstalls) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{calm(plugin.On(p.Bus, func(e plugin.Event) bool {
		_, ok := e.(plugin.InstallProgress)
		return ok
	}))}
}

// pluginBrowse is what the registries offer.
type pluginBrowse struct{ Deps }

func (pluginBrowse) Normalize(*pageapi.None) error { return nil }

func (p pluginBrowse) Read(ctx context.Context, _ pageapi.None) (out pageapi.PluginCatalog, err error) {
	res, err := answer(p.Plugins().Browse(ctx, connect.NewRequest(&v1.BrowsePluginsRequest{})))
	if err != nil {
		return out, err
	}
	out.Platform = res.GetPlatform()
	if out.Registries, err = allSameFields[pageapi.PluginRegistry](res.GetRegistries()); err != nil {
		return out, err
	}
	out.Entries, err = allSameFields[pageapi.PluginOffer](res.GetEntries())
	return out, err
}

func (p pluginBrowse) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{plugin.Paced(time.Second, plugin.On(p.Bus, func(e plugin.Event) bool {
		_, read := e.(plugin.RegistryChanged)
		return read || installedChanged("")(e)
	}))}
}
