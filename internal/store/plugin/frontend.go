package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pack"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/ui"
)

// One immutable copy of the public files per enabled installation. The actor
// still has the usual enable/restart lifetime, but never launches a process.
type frontendPackage struct {
	pageSession     string
	backgroundOwner string
	manifest        pluginsdk.Manifest
	files           map[string]pack.Asset
	stop            <-chan struct{}
}

func (a *actor) runFrontend(info spawnInfo) error {
	var files map[string]pack.Asset
	if info.bundle != nil {
		files = info.bundle.files
	} else {
		var err error
		files, err = pack.ReadFrontend(info.dir, info.manifest)
		if err != nil {
			return fmt.Errorf("%w: %w", errPermanent, err)
		}
	}
	var backgroundOwner string
	if keepsBackgroundTabs(info.manifest) {
		backgroundOwner = a.name
	}
	a.mu.Lock()
	a.logs = info.logs
	a.mu.Unlock()
	pkg := &frontendPackage{pageSession: a.pageSession, backgroundOwner: backgroundOwner, manifest: info.manifest, files: files, stop: a.stopCh}
	now := a.m.opts.Now()
	a.m.update(a.name, a, func(e *entry) {
		a.frontend = pkg
		e.state, e.startedAt, e.protocol, e.caps, e.nextRestartAt = StateRunning, now, info.manifest.Protocol, nil, time.Time{}
	})
	info.logs.add("host", "", fmt.Sprintf("ready: %d packaged assets", len(files)))
	<-a.stopCh
	return nil
}

// keepsBackgroundTabs reports whether the manifest declares that its pages keep running
// while hidden.
func keepsBackgroundTabs(m pluginsdk.Manifest) bool {
	return m.FrontendOnly() && m.UIVersion == pluginsdk.UIVersion && slices.Contains(m.Permissions.Capabilities, pluginsdk.BackgroundActive)
}

// BackgroundTabs reports whether the plugin's open tabs keep running while hidden.
func (p Plugin) BackgroundTabs() bool { return p.Enabled && keepsBackgroundTabs(p.Manifest) }

func (m *Manager) frontend(name string) *frontendPackage {
	m.mu.Lock()
	defer m.mu.Unlock()
	if e := m.entries[name]; e != nil && e.actor != nil && e.state == StateRunning {
		return e.actor.frontend
	}
	return nil
}

// FrontendPage accompanies a standard details view. It can only be produced
// by the daemon, never by decoding a plugin's view/update.
type FrontendPage struct {
	PackageSession  string
	BackgroundOwner string
	Entry           string
	Files           map[string]pack.Asset
	Context         json.RawMessage
	Actions         []string
	Reads, Commands []string
	owner           *frontendPackage
	done            chan struct{}
	// open ends with the page: at done, or when its package stops.
	open    func() context.Context
	actions frontendActions
}

// untilClosed is a context that ends at the first of these. It is made, with its goroutine,
// for the first operation that is WhileOpen.
func untilClosed(done, stop <-chan struct{}) func() context.Context {
	return sync.OnceValue(func() context.Context {
		ctx, end := context.WithCancel(context.Background())
		go func() {
			defer end()
			select {
			case <-done:
			case <-stop:
			}
		}()
		return ctx
	})
}

func (in *instance) closeFrontendLocked() {
	if in.frontend != nil {
		close(in.frontend.done)
		in.frontend = nil
	}
}

var linkedTabs = []struct{ key, label, command string }{
	{"open-thread", "Open thread", "thread.open"},
	{"open-terminal", "New terminal", "terminal.new"},
}

func (in *instance) openFrontend(pkg *frontendPackage) {
	in.mu.Lock()
	defer in.mu.Unlock()
	select {
	case <-pkg.stop:
		return
	default:
	}
	if len(in.watchers) == 0 || in.frontend != nil && in.frontend.owner == pkg {
		return
	}
	in.closeFrontendLocked()
	in.endOpeningLocked()
	in.stopTimer(&in.firstView)
	in.openConn = nil
	m := pkg.manifest
	i := slices.IndexFunc(m.Surfaces, func(s pluginsdk.SurfaceSpec) bool { return s.ID == in.surfaceID })
	if i < 0 {
		in.setStateLocked(PhaseFailed, "This page is no longer in the plugin.", StateRunning)
		return
	}
	spec := m.Surfaces[i]
	contextJSON, _ := json.Marshal(in.pctx)
	pg := &FrontendPage{PackageSession: pkg.pageSession, BackgroundOwner: pkg.backgroundOwner, owner: pkg, done: make(chan struct{}), Entry: spec.Entry, Files: pkg.files, Context: contextJSON}
	pg.open = untilClosed(pg.done, pkg.stop)
	details := []ui.Pair{ui.NewPair("package", "Plugin", ui.Plain(m.DisplayNameOr()+" "+m.Version)), ui.NewPair("entry", "Page", ui.Plain(pg.Entry))}
	for _, op := range in.h.m.opts.Operations {
		if op.Needs == pageapi.LinkedThread && in.pctx.ThreadID == "" {
			continue
		}
		if op.Kind == pageapi.Read {
			pg.Reads = append(pg.Reads, op.Name)
		} else {
			pg.Commands = append(pg.Commands, op.Name)
		}
	}
	v := &ui.View{Header: &ui.Header{Title: spec.Title}, Nodes: []ui.Node{ui.NewPairs("details", details...)}}
	var buttons []ui.Button
	if in.pctx.ThreadID != "" && strings.HasPrefix(in.scope, "thread:") {
		for _, tab := range linkedTabs {
			pg.Actions = append(pg.Actions, tab.key)
			buttons = append(buttons, ui.EventButton(tab.key, tab.label, tab.key))
		}
	}
	if len(buttons) > 0 {
		v.Nodes = append(v.Nodes, ui.NewActions("links", buttons...))
	}
	if err := v.Validate(); err != nil {
		in.setStateLocked(PhaseFailed, err.Error(), StateRunning)
		return
	}
	in.version++
	in.forgetPageErrorsLocked()
	in.base, _ = json.Marshal(v)
	in.view, in.frontend, in.hostRendered, in.closedFor = v, pg, false, ""
	in.assets = nil
	in.page = bindPage(pkg.pageSession, savedKey(in), "", pg.Entry)
	in.installLogsLocked(v)
	in.indexLocked(v, in.h.m.opts.Now())
	in.setStateLocked(PhaseLive, "", StateRunning)
}

// A page supplies a key. The instance supplies the thread. No page-supplied
// arguments, shell input, paths or caller context go to the command registry.
func (m *Manager) actFrontend(ctx context.Context, in *instance, pkg *frontendPackage, req ActRequest) (uint64, error) {
	in.mu.Lock()
	pg, ver, thread := in.frontend, in.version, in.pctx.ThreadID
	live := in.state.Phase == PhaseLive
	in.mu.Unlock()
	if pg == nil || pg.owner != pkg || !live || (req.Version != 0 && req.Version != ver) {
		return 0, staleVersionError{}
	}
	if thread == "" || req.Value != nil || len(req.Values) > 0 || req.Action != "" || !slices.Contains(pg.Actions, req.Key) {
		return 0, fmt.Errorf("%w: no such linked tab action", ErrFailedPrecondition)
	}
	for _, tab := range linkedTabs {
		if tab.key != req.Key {
			continue
		}
		var args map[string]string
		if tab.command == "thread.open" {
			args = map[string]string{"id": thread, "focus": "true"}
		}
		uctx := command.Context{ActiveThreadID: thread, Origin: command.OriginPlugin}
		_, err := m.opts.Commands.Invoke(ctx, uctx, tab.command, args)
		if err != nil {
			return 0, fmt.Errorf("%w: %v", ErrPluginRefused, err)
		}
		return ver, nil
	}
	return 0, fmt.Errorf("%w: unknown linked tab", ErrFailedPrecondition)
}
