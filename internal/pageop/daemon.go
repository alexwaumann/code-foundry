package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.DaemonVersionRead, daemonVersion{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.DaemonCapabilities, capabilities{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.UpdateGet, updateGet{d}) })
}

// daemonVersion is what runs.
type daemonVersion struct{ Deps }

func (daemonVersion) Normalize(*pageapi.None) error { return nil }

func (d daemonVersion) Read(ctx context.Context, _ pageapi.None) (pageapi.DaemonVersion, error) {
	res, err := answer(d.Health.Version(ctx, connect.NewRequest(&v1.VersionRequest{})))
	if err != nil {
		return pageapi.DaemonVersion{}, err
	}
	src := version.Info{Version: res.GetVersion(), Commit: res.GetCommit()}.Source()
	return pageapi.DaemonVersion{
		Version: res.GetVersion(), Commit: res.GetCommit(), GoVersion: res.GetGoVersion(), WelcomePage: res.GetWelcomePage(),
		SourceURL: src.URL, SourceRef: src.Ref,
	}, nil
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

// updateGet is whether there is a newer version, and how far it is.
type updateGet struct{ Deps }

func (updateGet) Normalize(*pageapi.None) error { return nil }

// The check is fetched data, so it says how fresh it is as every such read does.
func (u updateGet) Read(ctx context.Context, _ pageapi.None) (pageapi.UpdateStatus, error) {
	res, err := answer(u.Update.Get(ctx, connect.NewRequest(&v1.GetUpdateStatusRequest{})))
	if err != nil {
		return pageapi.UpdateStatus{}, err
	}
	m := res.GetStatus()
	out, err := sameFields[pageapi.UpdateStatus](m)
	out.Refreshing, out.FetchedAt, out.Error = m.GetChecking(), timeOf(m.GetLastCheckedAt()), m.GetLastCheckError()
	return out, err
}

func (u updateGet) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{calm(plugin.On[update.Event](u.Bus, nil))}
}
