package pageop

import (
	"context"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/netpath"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.AppStatusRead, appStatus{d}) })
}

// AppProcess is the daemon's own process, and the windows that show the app.
type AppProcess struct {
	PID     int
	Started time.Time
	Home    string
	Socket  string
	// Presence is how much of the windows can be seen (api.Clients.Presence), Windows how many
	// there are. Nil: none.
	Presence func() presence.State
	Windows  func() int
	// WindowsChanged calls fn after the windows changed in either, until stop is called. Nil:
	// they never change.
	WindowsChanged func(fn func()) (stop func())
	// Network is whether the Mac is online. Nil: unknown.
	Network netpath.Source
}

// appStatus is what runs, whether there is a newer version, and whether the user looks.
type appStatus struct{ Deps }

func (appStatus) Normalize(*pageapi.AppStatusArgs) error { return nil }

func (a appStatus) Read(ctx context.Context, args pageapi.AppStatusArgs) (pageapi.AppStatus, error) {
	// A watch gets what the hourly checks bring; who reads once asked for a check now. Updates
	// that are off are no failure: the status says why.
	if args.Fresh && !plugin.Followed(ctx) {
		if _, err := a.Update.Check(ctx); err != nil && connect.CodeOf(err) != connect.CodeFailedPrecondition {
			return pageapi.AppStatus{}, &pageapi.Error{Code: failure(err), Err: err}
		}
	}
	build := a.Health.Build()
	up, err := a.updateStatus()
	if err != nil {
		return pageapi.AppStatus{}, err
	}
	src := version.Info{Version: build.Version, Commit: build.Commit}.Source()
	p := a.App
	out := pageapi.AppStatus{
		Version: build.Version, Commit: build.Commit, GoVersion: build.GoVersion, WelcomePage: a.Health.WelcomePage(),
		SourceURL: src.URL, SourceRef: src.Ref,
		Daemon: pageapi.AppDaemon{PID: p.PID, StartedAt: p.Started, Home: p.Home, Socket: p.Socket},
		Window: pageapi.AppWindow{State: "none"},
		Update: up,
	}
	if p.Presence != nil {
		st := p.Presence()
		out.Window.State, out.Window.Attended = pageapi.AppWindowState(st.Kind.String()), st.Attended
	}
	if p.Windows != nil {
		out.Window.Windows = p.Windows()
	}
	if p.Network != nil && p.Network.State() != netpath.Unknown {
		out.Network = pageapi.NetworkState(p.Network.State())
	}
	return out, nil
}

// Names: a fresh read is no answer for one that is not.
func (appStatus) Names(a pageapi.AppStatusArgs) bool { return !a.Fresh }

// The update moves often during a download, the windows whenever the user switches apps, and
// the network when the Mac goes online or offline.
func (a appStatus) Changes(pageapi.AppStatusArgs) []plugin.Change {
	return []plugin.Change{calm(plugin.On[update.Event](a.Bus, nil)), plugin.From(a.windowsChanged), plugin.From(a.networkChanged)}
}

// networkChanged is a change whenever the Mac goes online or offline.
func (d Deps) networkChanged(ctx context.Context, changed func()) error {
	if d.App.Network == nil {
		return nil
	}
	stop := d.App.Network.Changed(changed)
	go func() {
		<-ctx.Done()
		stop()
	}()
	return nil
}

// windowsChanged is a change whenever a window opens, closes, or is brought to the front.
func (d Deps) windowsChanged(ctx context.Context, changed func()) error {
	if d.App.WindowsChanged == nil {
		return nil
	}
	stop := d.App.WindowsChanged(changed)
	go func() {
		<-ctx.Done()
		stop()
	}()
	return nil
}

// updateStatus is whether there is a newer version, and how far it is. The check is fetched
// data, so it says how fresh it is as every such read does.
func (d Deps) updateStatus() (pageapi.UpdateStatus, error) {
	m := d.Update.Status()
	out, err := sameFields[pageapi.UpdateStatus](m)
	out.Refreshing, out.FetchedAt, out.Error = m.GetChecking(), timeOf(m.GetLastCheckedAt()), m.GetLastCheckError()
	return out, err
}
