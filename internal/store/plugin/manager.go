package plugin

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/childproc"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/pluginskills"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Defaults for Options.
const (
	DefaultInitTimeout     = 5 * time.Second
	DefaultPingInterval    = 30 * time.Second
	DefaultPingTimeout     = 5 * time.Second
	DefaultShutdownTimeout = 2 * time.Second
	DefaultKillGrace       = 2 * time.Second
	DefaultBackoffBase     = time.Second
	DefaultBackoffMax      = 60 * time.Second
	DefaultDevBackoffMax   = 2 * time.Second
	// DefaultCrashLimit crashes within DefaultCrashWindow make a plugin failed.
	DefaultCrashLimit  = 5
	DefaultCrashWindow = 10 * time.Minute
	// DefaultStableAfter of running forgives earlier crashes.
	DefaultStableAfter = 10 * time.Minute
)

// CommandHost is the command registry as the plugin store uses it: the plugins'
// commands go in with ReplacePrefix, and host/invoke runs commands with Invoke.
// *command.Registry implements it.
type CommandHost interface {
	Get(name string) (command.Command, bool)
	ReplacePrefix(prefix string, cmds []command.Command) error
	Invoke(ctx context.Context, uctx command.Context, name string, raw map[string]string, opts ...command.InvokeOption) (command.Result, error)
}

var _ CommandHost = (*command.Registry)(nil)

// Options configures a Manager. DB, Dir, DataDir, LogDir and Commands are required.
type Options struct {
	Services proxyfetch.ServiceClient
	// Bundled is the app's read-only filesystem with one plugin per
	// bundled/<name>/ directory. Nil omits bundled packages.
	Bundled fs.FS
	// BuiltIns are the built-in views, by kind: their packages are bundled ones that are always
	// on (builtin.go). Nil takes the app's (BuiltIns()); a test sets its own.
	BuiltIns map[string]BuiltIn
	// Operations are what a page can call. Default: pageapi.Operations(); a test may have its
	// own (pageapi.NewRead).
	Operations []pageapi.Operation
	// Providers answer the page operations of the host (internal/pageop).
	Providers []Provider
	// Dir holds the packages (paths.Plugins), DataDir the plugins' own state
	// (paths.PluginData), LogDir their logs (paths.PluginLogs).
	Dir, DataDir, LogDir string
	// Children records the processes it starts, for the daemon that follows one that died.
	Children *childproc.Ledger
	DB       *sql.DB
	Commands CommandHost
	// Secrets keeps secret values (default Keychain{}).
	Secrets SecretStore
	Bus     *bus.Bus     // default: a private bus
	Log     *slog.Logger // default: slog.Default()
	// Home is the directory a folder that `plugin install` links must be inside ("" checks nothing).
	Home string
	// HostVersion is sent in initialize.
	HostVersion string
	// Environ is the daemon's environment the plugin's minimal one is taken from
	// (default os.Environ()).
	Environ []string
	Now     func() time.Time
	// Threads and Terminals keep the plugins' own threads and terminals (threads.go,
	// terminals.go); nil refuses thread/* and terminal/*. The daemon adapts its stores.
	Threads   OwnedThreads
	Terminals OwnedTerminals
	// EnvWait bounds how long a spawn waits for a starting plugin's session environment
	// (environment.go; default DefaultEnvWait). EnvSettle is how long after initialized a
	// starting plugin counts as having had its chance to push (default envSettle).
	EnvWait, EnvSettle time.Duration

	// Timing; zero values take the defaults above.
	InitTimeout, PingInterval, PingTimeout, ShutdownTimeout, KillGrace time.Duration
	BackoffBase, BackoffMax, DevBackoffMax, CrashWindow, StableAfter   time.Duration
	CrashLimit                                                         int
	LogMaxBytes                                                        int64
	LogTail                                                            int
	// RestartAfter is the wait before a crashed plugin starts again (default time.After). A test
	// holds a restart with it, to see what shows while the plugin is down.
	RestartAfter func(time.Duration) <-chan time.Time

	// Facts answers the predicates' host facts (threads, projects, pull request
	// checks); nil knows only the context's ids. Emitter sends UI intents (show
	// commands, host/invoke with confirm "ask", toasts); nil sends none.
	Facts   FactSource
	Emitter command.Emitter
	// FileRefused reports whether pages may not read the file at path, following symlinks.
	// No file surface opens for one, so the app shows it with its own view, unless the user
	// showed it in the File tab (FileGrants). Nil refuses none.
	FileRefused func(path string) bool
	// FileGrants are the files that pages may not read and that the user showed to the view of
	// a File tab (internal/store/filegrant). Nil: none was.
	FileGrants FileGrants
	// WriteRefused reports a folder that plugin copy writes nothing in, however it is
	// spelled: Code Foundry's own (preview.Floor.KeptFromThreads). Nil refuses none.
	WriteRefused func(dir string) bool
	// Tabs opens a surface for a thread as a tab of the window shell's layout (the show
	// commands of thread and pull request surfaces); nil sends their show intent instead.
	Tabs TabOpener
	// TabOf is the window's layout tab called id, nil for none: a Gallery tab's images, for the
	// file surface that draws it (gallery targets). Nil knows no tab.
	TabOf func(id string) *layout.Tab
	// CaughtUp returns once the stores that follow others, as the layout follows the threads, show
	// what changed until the call, or once the context is over. A page's result waits for it
	// (SettlePageWatches). Nil: none follows another.
	CaughtUp func(context.Context)
	// Companions manages task links on ordinary shell tabs.
	Companions CompanionHost
	// Surface timing; zero values take DefaultSurfaceGrace, DefaultFirstViewTimeout,
	// DefaultCoalesce and DefaultActTimeout (how long an act waits for the plugin).
	SurfaceGrace, FirstViewTimeout, CoalesceInterval, ActTimeout time.Duration
	// PageGrace is how long a page whose user has a question of it open stays open after its last
	// window stopped watching it; zero takes DefaultPageGrace.
	PageGrace time.Duration
	// FloodQuiet is how long a throttled surface stays under the flood rate before its
	// throttle lifts; zero takes DefaultFloodQuiet.
	FloodQuiet time.Duration
	// CallTime is how long a page's call may take, its action's run too, unless the operation
	// says it takes longer (Manager.callLimit); zero takes DefaultCallTime.
	CallTime time.Duration

	// Registry reads the plugin registries for install, update and browse (install.go,
	// updates.go); nil refuses installing from a registry or a release.
	Registry *registry.Client
	// Wakes keeps the wake subscriptions to the plugins' sources and delivers their
	// fires (wakes.go); nil refuses wake/fire. The daemon adapts the thread store.
	Wakes WakeSink
	// Notifications keeps the plugins' notifications in the bell (notify.go); nil
	// refuses notification/* and a notification attached to wake/fire. The daemon adapts
	// the notification store.
	Notifications NotificationSink

	// Shell runs a watched dev plugin's build as `Shell -lc <build>` (devbuild.go;
	// default: $SHELL of Environ, else /bin/zsh). DevWatchInterval is how often a watched
	// dev folder is scanned, DevBuildTimeout how long one build may take; zero values
	// take DefaultDevWatchInterval and DefaultDevBuildTimeout.
	Shell                             string
	DevWatchInterval, DevBuildTimeout time.Duration

	// SkillsDir is the skills folder every thread's claude loads (paths.Paths.Claude's
	// .claude/skills), where the enabled plugins' skills are copied (skills.go); "" places
	// none. SkillChoices is the file of the skills the user turned off
	// (paths.Paths.PluginSkills); "" keeps them in memory only.
	SkillsDir, SkillChoices string
	// SkillsChanged, when set, is called after the plugins' skills were put in place, which may
	// have added or taken away some (the threads' slash commands).
	SkillsChanged func()
	// TurnedOff, when set, is called after the user turned plugin name off (Disable) or removed
	// it (Uninstall), however they asked, and never for a crash, a failed start, a restart, a
	// reload or an update. The daemon puts the views chosen for the plugin back on the built-in
	// (settings.Store.ForgetPluginViews) and returns their titles, which the plugin's log names.
	TurnedOff func(ctx context.Context, name string) ([]string, error)
	// UserRan, when set, is called as the user runs one of plugin name's commands (from the
	// window, its keys or a CLI): its backend may ask a question again at once
	// (command.Questions.UserRan).
	UserRan func(name string)
}

func (o *Options) defaults() {
	d := func(v *time.Duration, def time.Duration) {
		if *v <= 0 {
			*v = def
		}
	}
	if o.RestartAfter == nil {
		o.RestartAfter = time.After
	}
	d(&o.InitTimeout, DefaultInitTimeout)
	d(&o.PingInterval, DefaultPingInterval)
	d(&o.PingTimeout, DefaultPingTimeout)
	d(&o.ShutdownTimeout, DefaultShutdownTimeout)
	d(&o.KillGrace, DefaultKillGrace)
	d(&o.BackoffBase, DefaultBackoffBase)
	d(&o.BackoffMax, DefaultBackoffMax)
	d(&o.DevBackoffMax, DefaultDevBackoffMax)
	d(&o.CrashWindow, DefaultCrashWindow)
	d(&o.StableAfter, DefaultStableAfter)
	d(&o.SurfaceGrace, DefaultSurfaceGrace)
	d(&o.PageGrace, DefaultPageGrace)
	d(&o.FirstViewTimeout, DefaultFirstViewTimeout)
	d(&o.CoalesceInterval, DefaultCoalesce)
	d(&o.ActTimeout, DefaultActTimeout)
	d(&o.FloodQuiet, DefaultFloodQuiet)
	d(&o.CallTime, DefaultCallTime)
	d(&o.DevWatchInterval, DefaultDevWatchInterval)
	d(&o.DevBuildTimeout, DefaultDevBuildTimeout)
	if o.CrashLimit <= 0 {
		o.CrashLimit = DefaultCrashLimit
	}
	if o.LogMaxBytes <= 0 {
		o.LogMaxBytes = DefaultLogMaxBytes
	}
	if o.LogTail <= 0 {
		o.LogTail = DefaultLogTail
	}
	if o.Secrets == nil {
		o.Secrets = Keychain{}
	}
	if o.Bus == nil {
		o.Bus = bus.New()
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	if o.BuiltIns == nil {
		o.BuiltIns = BuiltIns()
	}
	if o.Operations == nil {
		o.Operations = pageapi.Operations()
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Environ == nil {
		o.Environ = os.Environ()
	}
	if o.Shell == "" {
		o.Shell = "/bin/zsh"
		for _, kv := range o.Environ {
			if v, ok := strings.CutPrefix(kv, "SHELL="); ok && filepath.IsAbs(v) {
				o.Shell = v
			}
		}
	}
}

// Manager is the Store: discovery, consent, and one actor per enabled plugin.
type Manager struct {
	resources    resourcePool
	operations   map[string]pageapi.Operation
	providers    map[string]Provider
	secretOwners secretOwners
	opts         Options
	log          *slog.Logger

	// opMu serializes the operations that start and stop actors (Enable, Disable,
	// Restart, Dev, Reload, Close); they may wait for a plugin to stop.
	opMu sync.Mutex

	// mu guards entries, forUser and closed; reads use snap.
	mu      sync.Mutex
	entries map[string]*entry
	// forUser are the plugins' command runs for the user now (runsForUser).
	forUser map[string]*userRuns
	bundles map[string]*bundle           // immutable for the daemon lifetime
	builtIn map[string]map[string]string // the built-ins' packages: surface → kind; immutable too
	closed  bool
	snap    atomic.Pointer[Snapshot]

	// Surfaces and availability (surface.go, facts.go, show.go).
	surf     *surfaceHub
	preds    predicates
	ctxFacts contextFacts
	checks   checksCache
	avail    availabilityNotifier

	// env is the plugins' session environments (environment.go).
	env envState

	// inst is where packages came from and the registries' last index (install.go,
	// updates.go).
	inst installState

	// devw is the watched dev plugins (devwatch.go).
	devw devWatchState

	// skillOff and skillSyncIssues (guarded by mu) are the skills the user turned off and what
	// went wrong putting skills in place, by plugin; skillBatch (opMu) holds syncSkills
	// back during a reload, which syncs once at its end (skills.go).
	skillOff        skillChoices
	skillSyncIssues map[string][]string
	skillBatch      bool
}

var _ Store = (*Manager)(nil)

// entry is one known plugin. Fields are guarded by Manager.mu.
type entry struct {
	bundle   *bundle
	name     string
	link     string // <Dir>/<name>
	dir      string // link resolved
	dev      bool
	manifest pluginsdk.Manifest
	loaded   pluginsdk.Manifest // the last one without a loadErr; zero until there was one
	loadErr  string             // "" when the manifest is valid and this Code Foundry runs the plugin
	needs    UpdateNeed         // what loadErr says has to be updated; "" when it says something else
	warnings []string
	regErr   string
	row      row
	// skills are the package's skills (skills.go); skillIssues what is wrong with the others.
	skills      []pluginskills.Skill
	skillIssues []string

	state         State
	pid           int
	startedAt     time.Time
	nextRestartAt time.Time
	restarts      int
	lastError     string
	protocol      int

	actor *actor
	logs  *logBuffer

	// devBuild is the watched dev plugin's last build; devWatchOff says why its watch
	// stopped on its own (devwatch.go).
	devBuild    DevBuild
	devWatchOff string
}

// New returns a Manager with nothing loaded: Start scans the plugins dir and starts
// every enabled plugin (the daemon calls it once every command is registered, so a
// starting plugin's host/invoke finds them). Close it to stop the plugins.
func New(opts Options) (*Manager, error) {
	if opts.DB == nil || opts.Commands == nil || opts.Dir == "" || opts.DataDir == "" || opts.LogDir == "" {
		return nil, errors.New("plugin: Options.DB, Commands, Dir, DataDir and LogDir are required")
	}
	opts.defaults()
	for _, d := range []string{opts.Dir, opts.DataDir, opts.LogDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, fmt.Errorf("plugin: %w", err)
		}
	}
	m := &Manager{opts: opts, log: opts.Log, entries: map[string]*entry{}, operations: operations(opts.Operations)}
	var err error
	if m.providers, err = byName(m.operations, opts.Providers); err != nil {
		return nil, fmt.Errorf("plugin: %w", err)
	}
	m.bundles = loadBundles(opts.Bundled, opts.Log)
	m.builtIn = m.builtInPackages(opts.BuiltIns)
	m.avail.interval = availabilityInterval
	m.devw.ticker = realTicker
	m.devw.buildTimer = realTimer
	m.surf = newSurfaceHub(m)
	m.rebuildLocked()
	go m.surf.run(bus.Subscribe[Event](opts.Bus, 256))
	return m, nil
}

// Start scans the plugins dir, loads the user's choices and starts every enabled plugin
// (in parallel, without waiting for them).
func (m *Manager) Start(ctx context.Context) error {
	if err := m.loadSkillChoices(); err != nil {
		m.log.Warn("plugin: skill switches", "err", err)
	}
	// The last session environments first: a plugin starting now may push a newer one.
	if err := m.loadEnvironments(ctx); err != nil {
		m.log.Warn("plugin: saved session environments", "err", err)
	}
	if err := m.loadInstalls(ctx); err != nil {
		return err
	}
	if err := m.reviveWaiting(ctx); err != nil {
		m.log.Warn("plugin: plugins an update turned off", "err", err)
	}
	if err := m.Reload(ctx); err != nil {
		return err
	}
	m.sweep(ctx)
	return nil
}

// Bus returns the bus events are published on.
func (m *Manager) Bus() *bus.Bus { return m.opts.Bus }

// Snapshot implements Store.
func (m *Manager) Snapshot() *Snapshot { return m.snap.Load() }

// rebuildLocked publishes a new snapshot and the events of what changed in it. m.mu held (or m
// owned exclusively).
func (m *Manager) rebuildLocked(events ...Event) {
	ps := make([]Plugin, 0, len(m.entries))
	for _, e := range m.entries {
		ps = append(ps, m.publicLocked(e))
	}
	slices.SortFunc(ps, func(a, b Plugin) int { return cmp.Compare(a.Name, b.Name) })
	bus.Commit(m.opts.Bus, func() { m.snap.Store(&Snapshot{Plugins: ps}) }, bus.Each(events)...)
}

// publishLocked rebuilds the snapshot and announces e. m.mu held.
func (m *Manager) publishLocked(e *entry) {
	m.rebuildLocked(Changed{Plugin: m.publicLocked(e)})
}

func (m *Manager) publicLocked(e *entry) Plugin {
	p := Plugin{
		Name: e.name, Dir: e.dir, Dev: e.dev, Manifest: e.manifest, Enabled: e.row.Enabled,
		ConsentedAt: e.row.ConsentedAt,
		State:       e.state, NeedsUpdate: e.needs, PID: e.pid, StartedAt: e.startedAt, NextRestartAt: e.nextRestartAt,
		Restarts: e.restarts, LastError: e.lastError, Protocol: e.protocol,
		LogPath: e.logs.file.Path(),
	}
	if e.dev {
		p.DevPath = e.dir
		p.DevWatch = e.row.DevWatch && e.row.Enabled && e.devWatchOff == ""
		p.DevBuild = e.devBuild
		p.DevBuild.Command = devConfig(e.dir, e.row.DevBuild, e.loaded).build
	}
	if e.bundle != nil && m.isBuiltIn(e.name) {
		p.BuiltIn = maps.Clone(m.builtIn[e.name])
	} else if e.loadErr == "" && e.row.ConsentedAt.IsZero() {
		q := consentOf(e.manifest, cmp.Or(e.row.Origin, m.currentOriginLocked(e.name)), len(e.skills))
		p.NeedsConsent, p.Consent, p.ConsentParts = true, q.Text(), q
	}
	p.Skills = m.skillsLocked(e)
	p.Issues = slices.Clone(e.warnings)
	p.Issues = append(p.Issues, e.skillIssues...)
	p.Issues = append(p.Issues, m.skillSyncIssues[e.name]...)
	if e.regErr != "" {
		p.Issues = append(p.Issues, e.regErr)
	}
	if e.needs == "" {
		p.Issues = append(p.Issues, m.predicateIssues(e.manifest)...)
	}
	p.Issues = append(p.Issues, m.surf.issuesOf(e.name)...)
	if e.loadErr != "" {
		p.LastError = e.loadErr
	}
	if e.bundle != nil {
		p.Installed = e.bundle.record()
	} else {
		m.installInfo(&p)
	}
	return p
}

// update runs fn on the entry a belongs to and publishes it; nothing happens when the
// entry is gone or no longer a's (a stale actor). a nil applies to any entry.
func (m *Manager) update(name string, a *actor, fn func(e *entry)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entries[name]
	if e == nil || (a != nil && e.actor != a) {
		return
	}
	fn(e)
	m.publishLocked(e)
}

func (m *Manager) entry(name string) (*entry, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.entries[name]
	return e, ok
}

// found is a package discovered on disk or in the app.
type found struct {
	bundle    *bundle
	link, dir string
	dev       bool
	manifest  pluginsdk.Manifest
	warnings  []string
	err       error
	// skills and skillIssues are read with the manifest (readSkills).
	skills      []pluginskills.Skill
	skillIssues []string
}

// discover scans Dir: every directory (or symlink to one) not starting with a dot.
func (m *Manager) discover() (map[string]found, error) {
	ents, err := os.ReadDir(m.opts.Dir)
	if err != nil {
		return nil, fmt.Errorf("plugin: scan %s: %w", m.opts.Dir, err)
	}
	out := map[string]found{}
	for _, de := range ents {
		name := de.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		link := filepath.Join(m.opts.Dir, name)
		fi, err := os.Stat(link)
		if err != nil || !fi.IsDir() {
			continue
		}
		f := found{link: link, dev: de.Type()&fs.ModeSymlink != 0}
		if f.dir, err = filepath.EvalSymlinks(link); err != nil {
			f.dir, f.err = link, err
		} else {
			f.manifest, f.warnings, f.err = m.readManifest(f.dir)
			if (f.err == nil || updateNeed(f.err) != "") && f.manifest.Name != name {
				f.err = fmt.Errorf("the directory is %q but plugin.json names %q", name, f.manifest.Name)
			}
			readSkills(&f)
		}
		out[name] = f
	}
	return out, nil
}

// maxManifestBytes bounds plugin.json (a real one is a few KB).
const maxManifestBytes = 1 << 20

// manifestData is dir/plugin.json: a regular file of at most
// maxManifestBytes (a FIFO would block discovery, and the store with it; /dev/zero or a
// huge file would fill memory).
func manifestData(dir string) ([]byte, error) {
	p := filepath.Join(dir, pluginsdk.ManifestFile)
	fi, err := os.Stat(p)
	switch {
	case err != nil:
		return nil, fmt.Errorf("read %s: %w", pluginsdk.ManifestFile, err)
	case !fi.Mode().IsRegular():
		return nil, fmt.Errorf("%s is not a regular file", pluginsdk.ManifestFile)
	}
	f, err := os.Open(p)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", pluginsdk.ManifestFile, err)
	}
	defer func() { _ = f.Close() }()
	data, err := io.ReadAll(io.LimitReader(f, maxManifestBytes+1))
	switch {
	case err != nil:
		return nil, fmt.Errorf("read %s: %w", pluginsdk.ManifestFile, err)
	case len(data) > maxManifestBytes:
		return nil, fmt.Errorf("%s is over %d bytes", pluginsdk.ManifestFile, maxManifestBytes)
	}
	return data, nil
}

// Reload implements Store.
func (m *Manager) Reload(ctx context.Context) error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	return m.reloadLocked(ctx)
}

// reloadLocked rescans Dir and applies what changed. opMu held.
func (m *Manager) reloadLocked(ctx context.Context) error {
	if m.isClosed() {
		return ErrClosed
	}
	// One sync for every plugin at the end, so no skill goes and comes back on the way.
	if !m.skillBatch {
		m.skillBatch = true
		defer func() {
			m.skillBatch = false
			m.syncSkills()
		}()
	}
	pkgs, err := m.discover()
	if err != nil {
		return err
	}
	rows, err := loadRows(ctx, m.opts.DB)
	if err != nil {
		return err
	}
	m.includeBundles(pkgs, rows)
	names := make([]string, 0, len(pkgs))
	for n := range pkgs {
		names = append(names, n)
	}
	slices.Sort(names)
	for _, name := range names {
		m.apply(ctx, name, pkgs[name], rows[name], false)
	}
	m.mu.Lock()
	var gone []*entry
	for name, e := range m.entries {
		if _, ok := pkgs[name]; !ok {
			gone = append(gone, e)
		}
	}
	m.mu.Unlock()
	for _, e := range gone {
		m.unregister(e.name)
		m.stopActor(e, StateDisabled)
		m.syncDevWatchGone(e.name)
		m.forget(ctx, e.name, nil, "the plugin was removed")
		m.surf.dropIssues(e.name)
		m.mu.Lock()
		delete(m.entries, e.name)
		m.rebuildLocked()
		m.mu.Unlock()
		e.logs.close()
		bus.Publish[Event](m.opts.Bus, Removed{Name: e.name})
	}
	return nil
}

// apply brings the entry for name in line with what is on disk and in the database:
// it records the manifest, stops the plugin when it cannot run as it is now, registers its
// commands, and starts, restarts (when the package changed, or always with restart) or leaves
// its actor. opMu held.
func (m *Manager) apply(ctx context.Context, name string, f found, r row, restart bool) {
	defer m.syncDevWatch(name)
	defer m.syncSkills()
	r.Name = name
	if f.bundle != nil && m.isBuiltIn(name) {
		// Always on: a choice the user made of the package before it was built in does not count.
		r.Enabled = true
	}
	m.mu.Lock()
	e, ok := m.entries[name]
	if !ok {
		e = &entry{name: name, state: StateDisabled,
			logs: newLogBuffer(filepath.Join(m.opts.LogDir, name+".log"), m.opts.LogMaxBytes, m.opts.LogTail, m.opts.Now)}
		e.logs.logged = func() { bus.Publish(m.opts.Bus, Logged{Name: name}) }
		m.entries[name] = e
	}
	changed := e.bundle != f.bundle || e.dir != f.dir || !reflect.DeepEqual(e.manifest, f.manifest) || (e.loadErr == "") != (f.err == nil)
	e.bundle = f.bundle
	e.link, e.dir, e.dev, e.manifest, e.warnings, e.row = f.link, f.dir, f.dev, f.manifest, f.warnings, r
	e.skills, e.skillIssues = f.skills, f.skillIssues
	e.loadErr, e.needs = "", updateNeed(f.err)
	if f.err == nil {
		e.loaded = f.manifest
	}
	switch {
	case f.err == nil:
	case e.needs == "":
		e.loadErr = "manifest: " + f.err.Error()
	case e.dev:
		e.loadErr = forAuthor(f.err)
	default:
		e.loadErr = f.err.Error()
	}
	running := e.actor != nil
	m.publishLocked(e)
	m.mu.Unlock()

	switch {
	case f.err != nil:
		m.unregister(name)
		m.stopActor(e, StateFailed)
	case !r.Enabled:
		m.unregister(name)
		m.stopActor(e, StateDisabled)
	default:
		m.register(e)
		m.dropUndeclaredWakes(name, f.manifest, e.logs)
		if running && (changed || restart) {
			m.stopActor(e, StateStopped)
			running = false
		}
		if !running {
			if !f.manifest.SessionEnv {
				// Only a declared session environment outlives the run that pushed it.
				if err := m.dropEnvironment(ctx, name); err != nil {
					m.log.Warn("plugin: cannot drop an old session environment", "plugin", name, "err", err)
				}
			}
			m.startActor(e)
		}
	}
}

func (m *Manager) isClosed() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.closed
}

// startActor starts a fresh actor for e (crash counts reset). opMu held.
func (m *Manager) startActor(e *entry) {
	a := newActor(m, e.name)
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	e.actor = a
	e.state, e.restarts, e.lastError, e.nextRestartAt = StateStarting, 0, "", time.Time{}
	m.publishLocked(e)
	m.mu.Unlock()
	go a.run()
}

// stopActor stops e's actor, if any, waits for it, and leaves e in final, or in
// StateIncompatible when this Code Foundry does not run the plugin. opMu held.
func (m *Manager) stopActor(e *entry, final State) {
	m.mu.Lock()
	if e.needs != "" {
		final = StateIncompatible
	}
	a := e.actor
	if a == nil {
		e.state = final
		m.publishLocked(e)
		m.mu.Unlock()
		return
	}
	e.state = StateStopping
	m.publishLocked(e)
	m.mu.Unlock()
	a.requestStop()
	<-a.done
	m.mu.Lock()
	if e.actor == a {
		e.actor = nil
	}
	e.state, e.pid, e.nextRestartAt = final, 0, time.Time{}
	m.publishLocked(e)
	m.mu.Unlock()
}

// Enable implements Store.
func (m *Manager) Enable(ctx context.Context, name string, consent bool) (EnableResult, error) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	return m.enableLocked(ctx, name, consent, "")
}

// EnableShown implements Store.
func (m *Manager) EnableShown(ctx context.Context, name, shown string) (EnableResult, error) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	return m.enableLocked(ctx, name, true, shown)
}

// errConsentChanged refuses a consent given to another consent text than the plugin's
// current one (EnableShown, DevShown).
func errConsentChanged(name string) error {
	return refuse.Changed("%w: plugin %s: it changed since you were asked; review it again", ErrFailedPrecondition, name)
}

func (m *Manager) enableLocked(ctx context.Context, name string, consent bool, shown string) (EnableResult, error) {
	if m.isClosed() {
		return EnableResult{}, ErrClosed
	}
	e, ok := m.entry(name)
	if !ok {
		return EnableResult{}, fmt.Errorf("%w: no plugin %q in %s", ErrNotFound, name, m.opts.Dir)
	}
	m.mu.Lock()
	loadErr, needs, mf, r, builtIn := e.loadErr, e.needs, e.manifest, e.row, e.bundle != nil && m.isBuiltIn(name)
	m.mu.Unlock()
	if builtIn {
		return EnableResult{Plugin: m.public(name)}, nil // always on, with no consent to give
	}
	if needs != "" {
		return EnableResult{}, causedError{msg: loadErr, cause: ErrFailedPrecondition}
	}
	if loadErr != "" {
		return EnableResult{}, fmt.Errorf("%w: plugin %s cannot run: %s", ErrFailedPrecondition, name, loadErr)
	}
	r.Name, r.Enabled = name, true
	if r.Origin == "" {
		// Consent binds to the package's source (origin.go).
		r.Origin = m.currentOrigin(name)
	}
	asks := r.ConsentedAt.IsZero()
	if asks {
		q := consentOf(mf, r.Origin, len(e.skills))
		text := q.Text()
		if !consent {
			return EnableResult{Plugin: m.public(name), NeedsConsent: true, Consent: text, ConsentParts: q}, nil
		}
		if shown != "" && command.ConfirmDigest(text) != shown {
			return EnableResult{}, errConsentChanged(name)
		}
		r.ConsentedAt = m.opts.Now().Truncate(time.Millisecond)
	}
	if err := saveRow(ctx, m.opts.DB, r, m.opts.Now()); err != nil {
		return EnableResult{}, err
	}
	m.mu.Lock()
	e.row = r
	f := found{link: e.link, dir: e.dir, dev: e.dev, manifest: e.manifest, warnings: e.warnings, bundle: e.bundle, skills: e.skills, skillIssues: e.skillIssues}
	m.mu.Unlock()
	if asks {
		e.logs.add("host", "", "enabled with your consent, from "+originWords(r.Origin))
	}
	m.apply(ctx, name, f, r, false)
	return EnableResult{Plugin: m.public(name)}, nil
}

func (m *Manager) public(name string) Plugin {
	p, _ := m.Snapshot().Plugin(name)
	return p
}

// Disable implements Store.
func (m *Manager) Disable(ctx context.Context, name string) (Plugin, error) {
	p, err := m.disable(ctx, name)
	if err == nil {
		m.turnedOff(ctx, name)
	}
	return p, err
}

// turnedOff tells Options.TurnedOff that the user turned name off or removed it, after opMu:
// the settings it writes publish to hooks that may call back in here.
func (m *Manager) turnedOff(ctx context.Context, name string) {
	if m.opts.TurnedOff == nil {
		return
	}
	views, err := m.opts.TurnedOff(ctx, name)
	if err != nil {
		m.log.Warn("plugin: put its views back on the built-in", "plugin", name, "err", err)
		return
	}
	if e, ok := m.entry(name); ok && len(views) > 0 {
		e.logs.add("host", "", "back on the built-in: "+strings.Join(views, ", "))
	}
}

func (m *Manager) disable(ctx context.Context, name string) (Plugin, error) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if m.isClosed() {
		return Plugin{}, ErrClosed
	}
	e, ok := m.entry(name)
	if !ok {
		return Plugin{}, fmt.Errorf("%w: no plugin %q", ErrNotFound, name)
	}
	if err := m.refuseBuiltIn(name, "turned off"); err != nil {
		return Plugin{}, err
	}
	m.mu.Lock()
	r := e.row
	m.mu.Unlock()
	r.Name, r.Enabled = name, false
	if err := saveRow(ctx, m.opts.DB, r, m.opts.Now()); err != nil {
		return Plugin{}, err
	}
	m.update(name, nil, func(e *entry) { e.row = r })
	m.syncSkills()
	m.unregister(name)
	m.stopActor(e, StateDisabled)
	m.syncDevWatch(name)
	m.forget(ctx, name, e.logs, "the plugin was disabled")
	e.logs.add("host", "", "disabled")
	return m.public(name), nil
}

// Restart implements Store. A watched dev plugin whose last build failed is built again first:
// what would start otherwise is the package from before that build. It fails as the watch does,
// with the running plugin as it was.
func (m *Manager) Restart(ctx context.Context, name string) (Plugin, error) {
	if w := m.devWatcher(name); w != nil && m.public(name).DevBuild.State == DevBuildFailed {
		if err := w.ask(ctx, true); err != nil {
			return Plugin{}, err
		}
		return m.public(name), nil
	}
	return m.restart(ctx, name)
}

// restart reads the plugin's package again and starts it afresh. It fails when nothing can
// start: the manifest is refused, or was made for another Code Foundry.
func (m *Manager) restart(ctx context.Context, name string) (Plugin, error) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if m.isClosed() {
		return Plugin{}, ErrClosed
	}
	e, ok := m.entry(name)
	if !ok {
		return Plugin{}, fmt.Errorf("%w: no plugin %q", ErrNotFound, name)
	}
	pkgs, err := m.discover()
	if err != nil {
		return Plugin{}, err
	}
	rows, err := loadRows(ctx, m.opts.DB)
	if err != nil {
		return Plugin{}, err
	}
	m.includeBundles(pkgs, rows)
	f, ok := pkgs[name]
	if !ok {
		return Plugin{}, fmt.Errorf("%w: plugin %s is no longer in %s", ErrNotFound, name, m.opts.Dir)
	}
	r := rows[name]
	if !r.Enabled {
		m.apply(ctx, name, f, r, false)
		return Plugin{}, fmt.Errorf("%w: plugin %s is disabled: enable it first", ErrFailedPrecondition, name)
	}
	e.logs.add("host", "", "restart requested")
	m.apply(ctx, name, f, r, true)
	p := m.public(name)
	if p.State == StateIncompatible {
		return Plugin{}, causedError{msg: p.LastError, cause: ErrFailedPrecondition}
	}
	if f.err != nil {
		return Plugin{}, causedError{msg: fmt.Sprintf("plugin %s cannot run: %s", name, p.LastError), cause: ErrFailedPrecondition}
	}
	return p, nil
}

// Dev implements Store. force lets the link take the name from a package of another
// source (another folder's link, an installed package, which it removes), deleting what
// that one left (origin.go); the consent text then says so.
func (m *Manager) Dev(ctx context.Context, dir string, consent, dryRun, force bool) (EnableResult, error) {
	return m.dev(ctx, dir, consent, dryRun, force, "")
}

// DevShown implements Store.
func (m *Manager) DevShown(ctx context.Context, dir, shown string, force bool) (EnableResult, error) {
	return m.dev(ctx, dir, true, false, force, shown)
}

func (m *Manager) dev(ctx context.Context, dir string, consent, dryRun, force bool, shown string) (EnableResult, error) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if m.isClosed() {
		return EnableResult{}, ErrClosed
	}
	if !filepath.IsAbs(dir) {
		return EnableResult{}, fmt.Errorf("%w: %q is not an absolute path", ErrInvalidArgument, dir)
	}
	real, err := filepath.EvalSymlinks(filepath.Clean(dir))
	if err != nil {
		return EnableResult{}, fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	if m.opts.Home != "" && !fsx.Within(m.opts.Home, real) {
		return EnableResult{}, fmt.Errorf("%w: %s is outside your home directory", ErrInvalidArgument, real)
	}
	if err := m.refuseInsidePlugins(real); err != nil {
		return EnableResult{}, err
	}
	mf, warnings, err := m.readManifest(real)
	if err != nil {
		return EnableResult{}, fmt.Errorf("%w: %s: %s", ErrInvalidArgument, real, forAuthor(err))
	}
	name := mf.Name
	link := filepath.Join(m.opts.Dir, name)
	if fi, err := os.Lstat(link); err == nil && fi.Mode()&fs.ModeSymlink == 0 && !force {
		return EnableResult{}, fmt.Errorf("%w: a plugin named %s is installed at %s; --force replaces it with a link to %s", ErrFailedPrecondition, name, link, real)
	}
	origin := originOf(KindPath, real)
	took, err := m.checkOrigin(ctx, name, origin, force)
	if err != nil {
		return EnableResult{}, err
	}
	rows, err := loadRows(ctx, m.opts.DB)
	if err != nil {
		return EnableResult{}, err
	}
	r := rows[name]
	needs := took != nil || r.ConsentedAt.IsZero()
	probe := found{dir: real, manifest: mf}
	readSkills(&probe)
	q := consentOf(mf, origin, len(probe.skills))
	if took != nil {
		q.Takeover = takeoverConsent(name, took)
	}
	text := q.Text()
	if dryRun || (needs && !consent) {
		p := Plugin{Name: name, Dir: real, Dev: true, DevPath: real, Manifest: mf, Issues: append(slices.Clone(warnings), probe.skillIssues...), State: StateDisabled, NeedsConsent: needs}
		for _, s := range probe.skills {
			p.Skills = append(p.Skills, Skill{Name: s.Name, Folder: s.Folder, Description: s.Description, Enabled: true})
		}
		if cur, ok := m.Snapshot().Plugin(name); ok {
			p.State, p.Enabled = cur.State, cur.Enabled
		}
		// Whether it watches once it is on, and what it builds with then: the row stays over a
		// link to another folder. plugin.install's question of a folder shows a sandboxed thread the build.
		p.DevWatch, p.DevBuild.Command = r.DevWatch, devConfig(real, r.DevBuild, mf).build
		return EnableResult{Plugin: p, NeedsConsent: needs, Consent: text, ConsentParts: q}, nil
	}
	if needs && shown != "" && command.ConfirmDigest(text) != shown {
		return EnableResult{}, errConsentChanged(name)
	}
	if shown != "" {
		// Enabling re-reads plugin.json after linking: bind it to the manifest checked here.
		shown = command.ConfirmDigest(ConsentText(mf, origin, len(probe.skills)))
	}
	took, err = m.claimLocked(ctx, name, origin, force)
	if err != nil {
		return EnableResult{}, err
	}
	if err := m.linkOverPackage(name, real, link); err != nil {
		return EnableResult{}, err
	}
	if rows, err = loadRows(ctx, m.opts.DB); err != nil {
		return EnableResult{}, err
	}
	r = rows[name]
	r.Name, r.DevPath = name, real
	if err := saveRow(ctx, m.opts.DB, r, m.opts.Now()); err != nil {
		return EnableResult{}, err
	}
	if err := m.reloadLocked(ctx); err != nil {
		return EnableResult{}, err
	}
	res, err := m.enableLocked(ctx, name, true, shown)
	if took != nil {
		res.RemovedThreads = took.removed
	}
	return res, err
}

// linkDir points link at target, replacing an existing symlink atomically.
func linkDir(target, link string) error {
	var b [4]byte
	_, _ = rand.Read(b[:])
	tmp := filepath.Join(filepath.Dir(link), ".link-"+hex.EncodeToString(b[:]))
	if err := os.Symlink(target, tmp); err != nil {
		return fmt.Errorf("plugin: link %s: %w", link, err)
	}
	if err := os.Rename(tmp, link); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("plugin: link %s: %w", link, err)
	}
	return nil
}

// Logs implements Store.
func (m *Manager) Logs(name string, n int) ([]LogLine, error) {
	e, ok := m.entry(name)
	if !ok {
		return nil, fmt.Errorf("%w: no plugin %q", ErrNotFound, name)
	}
	return e.logs.tail(n), nil
}

// FollowLogs implements Store.
func (m *Manager) FollowLogs(ctx context.Context, name string, n int) (<-chan LogLine, error) {
	e, ok := m.entry(name)
	if !ok {
		return nil, fmt.Errorf("%w: no plugin %q", ErrNotFound, name)
	}
	tail, live, cancel := e.logs.subscribe(n)
	out := make(chan LogLine, 64)
	go func() {
		defer close(out)
		defer cancel()
		for _, l := range tail {
			select {
			case out <- l:
			case <-ctx.Done():
				return
			}
		}
		for {
			select {
			case l, ok := <-live:
				if !ok {
					return
				}
				select {
				case out <- l:
				case <-ctx.Done():
					return
				}
			case <-ctx.Done():
				return
			}
		}
	}()
	return out, nil
}

// Secrets implements Store.
func (m *Manager) Secrets(ctx context.Context, name string) ([]SecretInfo, error) {
	release, err := m.secretOwners.acquire(ctx, name)
	if err != nil {
		return nil, err
	}
	defer release()
	return listSecrets(ctx, m.opts.DB, name)
}

// DeleteSecret implements Store. The Keychain item goes whether or not the database
// records it (an orphan is cleaned up); the database says whether there was one. The
// value is never read.
func (m *Manager) DeleteSecret(ctx context.Context, name, key string) error {
	if !registry.InstalledName(name) {
		return fmt.Errorf("%w: %q is not a plugin name", ErrInvalidArgument, name)
	}
	if !secretKeyPattern.MatchString(key) {
		return fmt.Errorf("%w: %q is not a secret key", ErrInvalidArgument, key)
	}
	origin := m.secretOrigin(name)
	release, err := m.secretOwners.acquire(ctx, name)
	if err != nil {
		return err
	}
	defer release()
	if origin != m.secretOrigin(name) {
		return refuse.Passing("%w: plugin changed while deleting the secret", ErrFailedPrecondition)
	}
	recorded, err := m.deleteSecretLocked(ctx, name, key)
	if err != nil {
		return err
	}
	if !recorded {
		return fmt.Errorf("%w: plugin %s has no secret %q", ErrNotFound, name, key)
	}
	if e, ok := m.entry(name); ok {
		e.logs.add("host", "", "secret deleted by the user: "+key)
	}
	m.secretChanged(name, key, true)
	return nil
}

// secretChanged tells a running plugin that somebody else saved or deleted one of its secrets
// (secret/changed): what its own backend does it knows. A plugin that is not running reads its
// secrets when it starts.
func (m *Manager) secretChanged(name, key string, deleted bool) {
	if conn := m.conn(name); conn != nil {
		_ = conn.Notify(hostkit.MethodSecretChanged, pluginsdk.SecretChanged{Key: key, Deleted: deleted})
	}
}

// Close stops every plugin (shutdown, then SIGTERM, then SIGKILL) and waits.
func (m *Manager) Close() error {
	// The watchers first, without opMu: one may be restarting its plugin.
	m.stopDevWatches()
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil
	}
	m.closed = true
	es := make([]*entry, 0, len(m.entries))
	for _, e := range m.entries {
		es = append(es, e)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	for _, e := range es {
		wg.Go(func() { m.stopActor(e, StateStopped) })
	}
	wg.Wait()
	m.surf.close()
	for _, e := range es {
		e.logs.close()
	}
	return nil
}
