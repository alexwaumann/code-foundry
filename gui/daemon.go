package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// EnvDaemonBinary points the GUI at a specific code-foundry binary to auto-start.
const EnvDaemonBinary = "CODE_FOUNDRY_BIN"

// DaemonEndpoint is how the frontend reaches the daemon's loopback listener.
type DaemonEndpoint struct {
	BaseURL string `json:"baseUrl"`
	Token   string `json:"token"`
}

// startBackoff is how long the host does not start the daemon again after it exited at
// start (a newer schema, a corrupt database, a hung daemon holding the lock): the
// frontend asks on every failed request and the relaunch watcher retries, so it would
// otherwise spawn a doomed daemon every second or two.
const startBackoff = 5 * time.Second

// DaemonService is bound to the frontend: the daemon's endpoint, starting it when needed.
type DaemonService struct {
	paths paths.Paths
	log   *slog.Logger
	mu    sync.Mutex // serialises auto-start attempts from concurrent calls
	// failed is the last start failure (client.ErrDaemonExited), at failedAt; mu held.
	failed   error
	failedAt time.Time
}

// NewDaemonService returns a DaemonService for the daemon at p.
func NewDaemonService(p paths.Paths, log *slog.Logger) *DaemonService {
	return &DaemonService{paths: p, log: log}
}

// GetDaemonEndpoint ensures the daemon is running (starting it if needed) and returns
// its loopback base URL and bearer token. The frontend calls it at startup and again
// whenever a request fails, which picks up a restarted daemon's new port and token.
func (s *DaemonService) GetDaemonEndpoint(ctx context.Context) (DaemonEndpoint, error) {
	return s.endpointAfter(ctx, false)
}

// StartDaemon starts a daemon that `daemon.stop` left off (client.ErrDaemonStopped, which
// GetDaemonEndpoint returns instead of starting it) and returns its endpoint: the window's
// Start button.
func (s *DaemonService) StartDaemon(ctx context.Context) (DaemonEndpoint, error) {
	return s.endpointAfter(ctx, true)
}

// endpointAfter connects (start: also when the daemon was stopped on purpose) and reads the
// endpoint.
func (s *DaemonService) endpointAfter(ctx context.Context, start bool) (DaemonEndpoint, error) {
	if _, err := s.dial(ctx, start); err != nil {
		return DaemonEndpoint{}, err
	}
	ep, err := s.endpoint()
	if err != nil {
		return DaemonEndpoint{}, err
	}
	return DaemonEndpoint{BaseURL: ep.BaseURL, Token: ep.Token}, nil
}

// endpoint is the running daemon's loopback listener with its own token, by which the daemon
// knows the app's window (internal/capability).
func (s *DaemonService) endpoint() (client.Endpoint, error) { return client.ReadEndpoint(s.paths) }

// connect returns a client for the daemon, starting it from daemonBinary() if it is not
// running. The frontend (through GetDaemonEndpoint) and the host's relaunch watcher both
// use it, so a daemon that stops (app.restart) comes back even while the webview is
// hidden and its timers are suspended. One stopped with daemon.stop stays off
// (client.ErrDaemonStopped) until StartDaemon.
func (s *DaemonService) connect(ctx context.Context) (*client.Client, error) {
	return s.dial(ctx, false)
}

// dial is connect; start also starts a daemon that daemon.stop left off.
func (s *DaemonService) dial(ctx context.Context, start bool) (*client.Client, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	bin, err := daemonBinary()
	if err != nil {
		s.log.Debug("no code-foundry binary found; can only use an already running daemon", "err", err)
	}
	// Within the backoff, only a daemon someone else started will do; the error is
	// the one that says why ours could not start (the frontend shows it).
	backoff := s.failed != nil && time.Since(s.failedAt) < startBackoff && !start
	// NoAutoStart when bin is empty: client.Connect would otherwise default to
	// os.Executable(), which here is the GUI, and spawn windows recursively.
	c, err := client.Connect(ctx, s.paths, client.ConnectOptions{DaemonBinary: bin, NoAutoStart: bin == "" || backoff, Start: start, Logger: s.log})
	switch {
	case err == nil:
		s.failed = nil
		return c, nil
	case backoff:
		return nil, s.failed
	}
	err = fmt.Errorf("connect to daemon: %w", err)
	if errors.Is(err, client.ErrDaemonExited) {
		if s.failed == nil || s.failed.Error() != err.Error() {
			s.log.Warn("daemon cannot start", "err", err)
		}
		s.failed, s.failedAt = err, time.Now()
	}
	return nil, err
}

// exportDaemonBinary sets CODE_FOUNDRY_BIN to the CLI this app auto-starts (the
// code-foundry next to it when installed), so the daemon and the threads it spawns inherit it and
// can call the CLI without it being on PATH.
func exportDaemonBinary(log *slog.Logger) {
	if os.Getenv(EnvDaemonBinary) != "" {
		return
	}
	bin, err := daemonBinary()
	if err != nil {
		return
	}
	_ = os.Setenv(EnvDaemonBinary, bin)
	log.Debug("daemon binary", "path", bin)
}

// daemonBinary finds the code-foundry CLI to spawn: $CODE_FOUNDRY_BIN, then a sibling
// of this executable (<app dir>/code-foundry when installed), then
// ../bin/code-foundry relative to the working directory (`wails3 dev` from gui/ after
// `make build`), then $PATH. It never returns this executable: spawning the GUI as
// the daemon opens another window, which spawns another, without end.
func daemonBinary() (string, error) {
	bin, err := lookupDaemonBinary()
	if err != nil {
		return "", err
	}
	if isSelf(bin) {
		return "", fmt.Errorf("%s resolves to this GUI executable (%s), not the code-foundry CLI", EnvDaemonBinary, bin)
	}
	return bin, nil
}

// isSelf reports whether path is the running executable.
func isSelf(path string) bool {
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	a, err := os.Stat(exe)
	if err != nil {
		return false
	}
	b, err := os.Stat(path)
	if err != nil {
		return false
	}
	return os.SameFile(a, b)
}

func lookupDaemonBinary() (string, error) {
	if b := os.Getenv(EnvDaemonBinary); b != "" {
		return b, nil
	}
	var candidates []string
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "code-foundry"))
	}
	if wd, err := os.Getwd(); err == nil {
		candidates = append(candidates, filepath.Join(wd, "..", "bin", "code-foundry"))
	}
	for _, c := range candidates {
		if fi, err := os.Stat(c); err == nil && !fi.IsDir() && fi.Mode()&0o111 != 0 {
			return filepath.Clean(c), nil
		}
	}
	if b, err := exec.LookPath("code-foundry"); err == nil {
		return b, nil
	}
	return "", errors.New("code-foundry not found: set " + EnvDaemonBinary + ", run `make build`, or put it on PATH")
}
