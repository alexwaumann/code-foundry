package pageop

import (
	"context"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.AppStatusRead, appStatus{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.DaemonCapabilities, capabilities{d}) })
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
}

// appStatus is what runs, whether there is a newer version, and whether the user looks.
type appStatus struct{ Deps }

func (appStatus) Normalize(*pageapi.None) error { return nil }

func (a appStatus) Read(ctx context.Context, _ pageapi.None) (pageapi.AppStatus, error) {
	res, err := answer(a.Health.Version(ctx, connect.NewRequest(&v1.VersionRequest{})))
	if err != nil {
		return pageapi.AppStatus{}, err
	}
	up, err := a.updateStatus(ctx)
	if err != nil {
		return pageapi.AppStatus{}, err
	}
	src := version.Info{Version: res.GetVersion(), Commit: res.GetCommit()}.Source()
	p := a.App
	out := pageapi.AppStatus{
		Version: res.GetVersion(), Commit: res.GetCommit(), GoVersion: res.GetGoVersion(), WelcomePage: res.GetWelcomePage(),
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
	return out, nil
}

// The update moves often during a download, and the windows whenever the user switches apps.
func (a appStatus) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{calm(plugin.On[update.Event](a.Bus, nil)), plugin.From(a.windowsChanged)}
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
func (d Deps) updateStatus(ctx context.Context) (pageapi.UpdateStatus, error) {
	res, err := answer(d.Update.Get(ctx, connect.NewRequest(&v1.GetUpdateStatusRequest{})))
	if err != nil {
		return pageapi.UpdateStatus{}, err
	}
	m := res.GetStatus()
	out, err := sameFields[pageapi.UpdateStatus](m)
	out.Refreshing, out.FetchedAt, out.Error = m.GetChecking(), timeOf(m.GetLastCheckedAt()), m.GetLastCheckError()
	return out, err
}

// capabilities is what the app can do, as far as nothing else gives it.
type capabilities struct{ Deps }

func (capabilities) Normalize(*pageapi.None) error { return nil }

func (c capabilities) Read(context.Context, pageapi.None) (out pageapi.Capabilities, err error) {
	has := c.Capabilities()
	for _, x := range has.Commands {
		out.Commands = append(out.Commands, pageapi.CapabilityCommand{Name: x.Name, Title: x.Title, Category: x.Category})
	}
	for _, x := range has.Pages {
		out.Pages = append(out.Pages, pageapi.CapabilityView(x))
	}
	for _, x := range has.Panels {
		out.Panels = append(out.Panels, pageapi.CapabilityView(x))
	}
	for _, x := range has.Rendering {
		out.Rendering = append(out.Rendering, pageapi.CapabilityNote{Name: x.Name, Description: x.What})
	}
	for _, x := range has.Skills {
		out.Skills = append(out.Skills, pageapi.CapabilitySkill(x))
	}
	return out, nil
}

// Only a plugin's commands come and go while the app runs.
func (c capabilities) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{plugin.Paced(schemaPace, plugin.On(c.Bus, installedChanged("")))}
}
