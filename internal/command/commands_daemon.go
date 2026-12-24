package command

import (
	"time"

	"github.com/alexwaumann/code-foundry/internal/version"
)

// DaemonInfo is the daemon's process, as app.status and daemon.start report it.
type DaemonInfo struct {
	PID     int
	Version version.Info
	Started time.Time
	Home    string
	Socket  string
	// Now defaults to time.Now.
	Now func() time.Time
}
