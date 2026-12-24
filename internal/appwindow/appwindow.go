// Package appwindow starts the app's window: the GUI that is installed next to the code-foundry
// binary. `code-foundry gui` and app.open start it. The GUI keeps one window for each home, so a
// second start brings the one that runs to the front.
package appwindow

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/update"
)

// Start starts the GUI of the code-foundry binary that runs, detached, pointed at that binary
// to start the daemon. It returns the GUI's path and its pid.
func Start() (bin string, pid int, err error) {
	exe, err := os.Executable()
	if err != nil {
		return "", 0, fmt.Errorf("locate code-foundry: %w", err)
	}
	if r, err := filepath.EvalSymlinks(exe); err == nil {
		exe = r
	}
	if bin, err = Binary(exe, isExecutable); err != nil {
		return "", 0, err
	}
	// The GUI is a bare executable, not an .app, so it is started directly, inheriting the
	// environment (CODE_FOUNDRY_HOME and friends). Stdio stays nil: /dev/null. Setsid: closing
	// the terminal, or the daemon stopping, does not take it down.
	cmd := exec.Command(bin)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Env = append(os.Environ(), paths.EnvBin+"="+exe)
	if err := cmd.Start(); err != nil {
		return "", 0, fmt.Errorf("start %s: %w", bin, err)
	}
	pid = cmd.Process.Pid
	// Waited for, not released: the daemon runs on, and a GUI that exits at once (a second one,
	// which shows the first) would stay a zombie until it stops. A CLI exits without waiting.
	go func() { _ = cmd.Wait() }()
	return bin, pid, nil
}

// isExecutable reports whether p is an executable regular file.
func isExecutable(p string) bool {
	fi, err := os.Stat(p)
	return err == nil && fi.Mode().IsRegular() && fi.Mode()&0o111 != 0
}

// Binary picks the GUI executable for the CLI at exe (symlinks resolved): <app dir>/Code
// Foundry when installed, else, for a repo CLI (./bin/code-foundry), the dev build "gui/bin/Code
// Foundry" from `make gui-build`.
func Binary(exe string, isExecutable func(string) bool) (string, error) {
	sibling := filepath.Join(filepath.Dir(exe), update.GUIName)
	if isExecutable(sibling) {
		return sibling, nil
	}
	if dev := filepath.Join(filepath.Dir(filepath.Dir(exe)), "gui", "bin", update.GUIName); isExecutable(dev) {
		return dev, nil
	}
	return "", fmt.Errorf("%s not found next to %s: install Code Foundry (install.sh) or run `make gui-build`", update.GUIName, exe)
}
