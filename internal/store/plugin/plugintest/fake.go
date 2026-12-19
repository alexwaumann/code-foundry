// Package plugintest provides fakes for code that consumes the plugin store: Fake, an
// in-memory plugin.Store for API handler tests (nothing runs), and Secrets, an in-memory
// plugin.SecretStore for store tests.
package plugintest

import (
	"cmp"
	"context"
	"fmt"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// Fake implements plugin.Store over a list of plugins the test sets with Put.
type Fake struct {
	bus *bus.Bus
	// Err, when set, is returned by every mutation.
	Err    error
	Shares []plugin.SecretShare
	// DevBuildErr, when set, is SetDevWatch's error turning the watch on.
	DevBuildErr error

	mu      sync.Mutex
	plugins map[string]plugin.Plugin
	logs    map[string][]plugin.LogLine
	secrets map[string][]plugin.SecretInfo
	envs    map[string]plugin.Environment
	// follows are FollowLogs' channels, by plugin.
	follows  map[string][]chan plugin.LogLine
	installs []plugin.Install
	menus    map[string][]pageapi.PluginMenuGroup
	// Calls records mutations ("enable hello consent=true", "disable hello", …).
	calls []string
}

var _ plugin.Store = (*Fake)(nil)

// New returns an empty fake publishing on b (a private bus if nil).
func New(b *bus.Bus) *Fake {
	if b == nil {
		b = bus.New()
	}
	return &Fake{bus: b, plugins: map[string]plugin.Plugin{}, logs: map[string][]plugin.LogLine{}, secrets: map[string][]plugin.SecretInfo{}}
}

// Put adds or replaces a plugin and publishes Changed.
func (f *Fake) Put(p plugin.Plugin) {
	f.mu.Lock()
	f.plugins[p.Name] = p
	f.mu.Unlock()
	bus.Publish[plugin.Event](f.bus, plugin.Changed{Plugin: p})
}

// Remove drops a plugin and publishes Removed (its package is gone).
func (f *Fake) Remove(name string) {
	f.mu.Lock()
	delete(f.plugins, name)
	f.mu.Unlock()
	bus.Publish[plugin.Event](f.bus, plugin.Removed{Name: name})
}

// AddLog appends log lines.
func (f *Fake) AddLog(name string, lines ...plugin.LogLine) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.logs[name] = append(f.logs[name], lines...)
	for _, ch := range f.follows[name] {
		for _, l := range lines {
			ch <- l
		}
	}
}

// PutInstall adds an install's last step, and publishes it.
func (f *Fake) PutInstall(i plugin.Install) {
	f.mu.Lock()
	f.installs = append([]plugin.Install{i}, f.installs...)
	f.mu.Unlock()
	bus.Publish[plugin.Event](f.bus, i.InstallProgress)
}

// Installs is what PutInstall put.
func (f *Fake) Installs() []plugin.Install {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.installs)
}

// PutMenu sets what Menu gives for a menu's item, and publishes AvailabilityChanged.
func (f *Fake) PutMenu(menu pageapi.PluginMenu, item string, groups []pageapi.PluginMenuGroup) {
	f.mu.Lock()
	if f.menus == nil {
		f.menus = map[string][]pageapi.PluginMenuGroup{}
	}
	f.menus[string(menu)+" "+item] = groups
	f.mu.Unlock()
	bus.Publish[plugin.Event](f.bus, plugin.AvailabilityChanged{})
}

// Menu is what PutMenu put for the menu's item, none if nothing.
func (f *Fake) Menu(menu pageapi.PluginMenu, item string) []pageapi.PluginMenuGroup {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.menus[string(menu)+" "+item])
}

// Follows is how many follow the plugin's log.
func (f *Fake) Follows(name string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.follows[name])
}

// PutSecret records a secret's name.
func (f *Fake) PutSecret(name, key string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.secrets[name] = append(f.secrets[name], plugin.SecretInfo{Key: key, UpdatedAt: time.UnixMilli(1)})
}

// Calls returns the recorded mutations.
func (f *Fake) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

// Snapshot implements plugin.Store.
func (f *Fake) Snapshot() *plugin.Snapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	s := &plugin.Snapshot{}
	for _, p := range f.plugins {
		s.Plugins = append(s.Plugins, p)
	}
	slices.SortFunc(s.Plugins, func(a, b plugin.Plugin) int { return cmp.Compare(a.Name, b.Name) })
	return s
}

func (f *Fake) get(name string) (plugin.Plugin, error) {
	p, ok := f.plugins[name]
	if !ok {
		return plugin.Plugin{}, fmt.Errorf("%w: no plugin %q", plugin.ErrNotFound, name)
	}
	return p, nil
}

// Enable implements plugin.Store: consent is needed while NeedsConsent is set.
func (f *Fake) Enable(_ context.Context, name string, consent bool) (plugin.EnableResult, error) {
	f.mu.Lock()
	f.calls = append(f.calls, fmt.Sprintf("enable %s consent=%v", name, consent))
	if f.Err != nil {
		f.mu.Unlock()
		return plugin.EnableResult{}, f.Err
	}
	p, err := f.get(name)
	if err != nil {
		f.mu.Unlock()
		return plugin.EnableResult{}, err
	}
	if p.NeedsConsent && !consent {
		f.mu.Unlock()
		return plugin.EnableResult{Plugin: p, NeedsConsent: true, Consent: p.Consent}, nil
	}
	p.Enabled, p.State, p.NeedsConsent, p.Consent = true, plugin.StateRunning, false, ""
	f.mu.Unlock()
	f.Put(p)
	return plugin.EnableResult{Plugin: p}, nil
}

// EnableShown implements plugin.Store: a shown digest other than the consent text's
// (command.ConfirmDigest) is refused while consent is needed.
func (f *Fake) EnableShown(ctx context.Context, name, shown string) (plugin.EnableResult, error) {
	if p, err := f.getLocked(name); err == nil && p.NeedsConsent && shown != "" && command.ConfirmDigest(p.Consent) != shown {
		f.mu.Lock()
		f.calls = append(f.calls, fmt.Sprintf("enable %s refused: consent text changed", name))
		f.mu.Unlock()
		return plugin.EnableResult{}, fmt.Errorf("%w: plugin %s: it changed since you were asked; review it again", plugin.ErrFailedPrecondition, name)
	}
	return f.Enable(ctx, name, true)
}

func (f *Fake) mutate(call, name string, fn func(p *plugin.Plugin)) (plugin.Plugin, error) {
	f.mu.Lock()
	f.calls = append(f.calls, call+" "+name)
	if f.Err != nil {
		f.mu.Unlock()
		return plugin.Plugin{}, f.Err
	}
	p, err := f.get(name)
	if err != nil {
		f.mu.Unlock()
		return plugin.Plugin{}, err
	}
	fn(&p)
	f.mu.Unlock()
	f.Put(p)
	return p, nil
}

// Disable implements plugin.Store.
func (f *Fake) Disable(_ context.Context, name string) (plugin.Plugin, error) {
	return f.mutate("disable", name, func(p *plugin.Plugin) { p.Enabled, p.State = false, plugin.StateDisabled })
}

// SetSkill implements plugin.Store: the plugin's skill of that name (a slash before it is
// fine) gets enabled; one it does not have is not found.
func (f *Fake) SetSkill(_ context.Context, name, skill string, on bool) (plugin.Plugin, error) {
	skill = strings.TrimPrefix(skill, "/")
	var missing bool
	p, err := f.mutate(fmt.Sprintf("skill %s %v", skill, on), name, func(p *plugin.Plugin) {
		i := slices.IndexFunc(p.Skills, func(s plugin.Skill) bool { return s.Name == skill })
		if i < 0 {
			missing = true
			return
		}
		p.Skills = slices.Clone(p.Skills)
		p.Skills[i].Enabled = on
	})
	if err == nil && missing {
		return plugin.Plugin{}, fmt.Errorf("%w: plugin %s has no skill %q", plugin.ErrNotFound, name, skill)
	}
	return p, err
}

// Restart implements plugin.Store.
func (f *Fake) Restart(_ context.Context, name string) (plugin.Plugin, error) {
	return f.mutate("restart", name, func(p *plugin.Plugin) { p.State, p.Restarts, p.LastError = plugin.StateRunning, 0, "" })
}

// Dev implements plugin.Store: dir's last element is the plugin's name.
func (f *Fake) Dev(ctx context.Context, dir string, consent, dryRun, _ bool) (plugin.EnableResult, error) {
	f.mu.Lock()
	f.calls = append(f.calls, fmt.Sprintf("dev %s consent=%v dry=%v", dir, consent, dryRun))
	f.mu.Unlock()
	name := lastElem(dir)
	if _, err := f.getLocked(name); err != nil {
		f.Put(plugin.Plugin{Name: name, Dev: true, DevPath: dir, State: plugin.StateDisabled, NeedsConsent: true,
			Manifest: pluginsdk.Manifest{Name: name, Version: "0.0.1", Protocol: 2, Exec: []string{"bin/" + name}}})
	}
	if dryRun {
		p, _ := f.getLocked(name)
		return plugin.EnableResult{Plugin: p, NeedsConsent: p.NeedsConsent, Consent: p.Consent}, nil
	}
	return f.Enable(ctx, name, consent)
}

// DevShown implements plugin.Store like EnableShown.
func (f *Fake) DevShown(ctx context.Context, dir, shown string, force bool) (plugin.EnableResult, error) {
	if _, err := f.Dev(ctx, dir, false, true, force); err != nil {
		return plugin.EnableResult{}, err
	}
	return f.EnableShown(ctx, lastElem(dir), shown)
}

// SetDevWatch implements plugin.Store: it records the call (`devwatch on=<on>
// build="<build>" <name>`) and sets DevWatch and the build command; DevBuildErr, when set, is a
// failed first build.
func (f *Fake) SetDevWatch(_ context.Context, name string, on bool, build string) (plugin.Plugin, error) {
	p, err := f.mutate(fmt.Sprintf("devwatch on=%v build=%q", on, build), name, func(p *plugin.Plugin) {
		p.DevWatch = on
		if build != "" {
			p.DevBuild.Command = build
		} else if p.DevBuild.Command == "" {
			p.DevBuild.Command = plugin.DefaultDevBuild
		}
	})
	if err == nil && on && f.DevBuildErr != nil {
		return p, f.DevBuildErr
	}
	return p, err
}

func (f *Fake) getLocked(name string) (plugin.Plugin, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.get(name)
}

func lastElem(p string) string {
	for i := len(p) - 1; i >= 0; i-- {
		if p[i] == '/' {
			return p[i+1:]
		}
	}
	return p
}

// Reload implements plugin.Store.
func (f *Fake) Reload(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "reload")
	return f.Err
}

// Logs implements plugin.Store.
func (f *Fake) Logs(name string, n int) ([]plugin.LogLine, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.get(name); err != nil {
		return nil, err
	}
	l := f.logs[name]
	if n > 0 && n < len(l) {
		l = l[len(l)-n:]
	}
	return slices.Clone(l), nil
}

// FollowLogs implements plugin.Store: the recorded lines, then those that AddLog adds until
// ctx ends.
func (f *Fake) FollowLogs(ctx context.Context, name string, n int) (<-chan plugin.LogLine, error) {
	lines, err := f.Logs(name, n)
	if err != nil {
		return nil, err
	}
	ch := make(chan plugin.LogLine, len(lines)+1000)
	for _, l := range lines {
		ch <- l
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.follows == nil {
		f.follows = map[string][]chan plugin.LogLine{}
	}
	f.follows[name] = append(f.follows[name], ch)
	go func() {
		<-ctx.Done()
		f.mu.Lock()
		defer f.mu.Unlock()
		f.follows[name] = slices.DeleteFunc(f.follows[name], func(c chan plugin.LogLine) bool { return c == ch })
		close(ch)
	}()
	return ch, nil
}

// Secrets implements plugin.Store.
func (f *Fake) Secrets(_ context.Context, name string) ([]plugin.SecretInfo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.secrets[name]), nil
}

func (f *Fake) SecretShares(context.Context) ([]plugin.SecretShare, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.Shares), f.Err
}

func (f *Fake) DecideSecretShare(_ context.Context, id string, allow bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("decide-secret %s allow=%t", id, allow))
	return f.Err
}

// DeleteSecret implements plugin.Store.
func (f *Fake) DeleteSecret(_ context.Context, name, key string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "delete-secret "+name+" "+key)
	list := f.secrets[name]
	i := slices.IndexFunc(list, func(s plugin.SecretInfo) bool { return s.Key == key })
	if i < 0 {
		return fmt.Errorf("%w: plugin %s has no secret %q", plugin.ErrNotFound, name, key)
	}
	f.secrets[name] = slices.Delete(list, i, i+1)
	return nil
}

// Secrets is an in-memory plugin.SecretStore.
type Secrets struct {
	mu   sync.Mutex
	vals map[string]string
	// Err, when set, is returned by every call.
	Err error
}

var _ plugin.SecretStore = (*Secrets)(nil)

// NewSecrets returns an empty store.
func NewSecrets() *Secrets { return &Secrets{vals: map[string]string{}} }

// Get implements plugin.SecretStore.
func (s *Secrets) Get(_ context.Context, p, key string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Err != nil {
		return "", false, s.Err
	}
	v, ok := s.vals[p+"/"+key]
	return v, ok, nil
}

// Set implements plugin.SecretStore.
func (s *Secrets) Set(_ context.Context, p, key, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Err != nil {
		return s.Err
	}
	s.vals[p+"/"+key] = value
	return nil
}

// Delete implements plugin.SecretStore.
func (s *Secrets) Delete(_ context.Context, p, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Err != nil {
		return s.Err
	}
	delete(s.vals, p+"/"+key)
	return nil
}
