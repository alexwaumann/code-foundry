package command

import (
	"context"
	"fmt"
	"reflect"
	"time"

	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// DaemonInfo is what the daemon.* commands report.
type DaemonInfo struct {
	PID     int
	Version version.Info
	Started time.Time
	Home    string
	Socket  string
	// Now defaults to time.Now.
	Now func() time.Time
}

// DaemonStatus is daemon.status's JSON result.
type DaemonStatus struct {
	PID     int    `json:"pid"`
	Version string `json:"version" doc:"dev for a build from source."`
	Commit  string `json:"commit,omitempty"`
	// StartedAt is when this daemon started; uptimeSeconds is how long ago, in whole seconds.
	StartedAt     time.Time `json:"startedAt"`
	UptimeSeconds int64     `json:"uptimeSeconds"`
	Home          string    `json:"home" doc:"The directory of the app's settings and data."`
	Socket        string    `json:"socket" doc:"The Unix socket the CLI and the app talk to it on."`
}

// RegisterDaemon registers daemon.status and daemon.version.
func RegisterDaemon(r *Registry, info DaemonInfo) error {
	if info.Now == nil {
		info.Now = time.Now
	}
	return r.RegisterAll(
		Command{
			Name:         "daemon.status",
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "Daemon Status",
			Description:  "Show the daemon's pid, version, uptime, and config home.",
			Category:     "Daemon",
			NoKeybinding: true,
			JSON:         reflect.TypeFor[DaemonStatus](),
			Run: func(context.Context, Context, Args) (Result, error) {
				up := info.Now().Sub(info.Started).Round(time.Second)
				return Result{
					Message: fmt.Sprintf("daemon pid %d, version %s, up %s, home %s",
						info.PID, info.Version.Version, up, info.Home),
					JSON: DaemonStatus{
						PID:           info.PID,
						Version:       info.Version.Version,
						Commit:        info.Version.Commit,
						StartedAt:     info.Started,
						UptimeSeconds: int64(up / time.Second),
						Home:          info.Home,
						Socket:        info.Socket,
					},
				}, nil
			},
		},
		Command{
			Name:         "daemon.version",
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "Daemon Version",
			Description:  "Show the daemon's build version and commit; --json adds the URL of its source at that build.",
			Category:     "Daemon",
			NoKeybinding: true,
			JSON:         reflect.TypeFor[pageapi.DaemonVersion](),
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				v := info.Version
				msg := "code-foundry " + v.Version
				if v.Commit != "" {
					msg += " (" + v.Commit + ")"
				}
				js, err := readOperation[pageapi.DaemonVersion](ctx, r, "daemon.version", nil)
				if err != nil {
					return Result{}, err
				}
				return Result{Message: msg + " " + v.GoVersion, JSON: js}, nil
			},
		},
	)
}
