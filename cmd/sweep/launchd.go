package main

import (
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func (c *config) label() string { return "dev.code-foundry.sweep." + c.target() }

func plistPath(c *config) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Library", "LaunchAgents", c.label()+".plist"), nil
}

// args are the tick's flags: everything that makes this target, resolved, so that the
// agent does not depend on the folder or the shell it was installed from.
func (c *config) args() []string {
	a := []string{
		"-repo", c.Repo, "-branch", c.Branch, "-remote", c.Remote, "-issues", c.Issues, "-label", c.Label,
		"-context", c.Context, "-project", c.Project,
		"-agents=" + strconv.FormatBool(c.Agents), "-release=" + strconv.FormatBool(c.Release),
		"-max-fixes", strconv.Itoa(c.MaxFixes),
		"-limit", c.Limit.String(), "-keep", strconv.Itoa(c.Keep), "-gap", c.Gap.String(),
		"-state", c.State, "-work", c.Work, "-logs", c.Logs,
	}
	if c.Model != "" {
		a = append(a, "-provider", c.Provider, "-model", c.Model)
	}
	return a
}

// plist is the launchd agent: a tick every Every, and one when it is loaded. launchd runs
// no job while the Mac sleeps or is off and starts the missed one on wake, so the sweep
// catches up then. Its output goes to launchd.log beside the sweep logs.
func plist(c *config) string {
	esc := func(s string) string {
		var b strings.Builder
		_ = xml.EscapeText(&b, []byte(s))
		return b.String()
	}
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>` + esc(c.label()) + `</string>
	<key>ProgramArguments</key>
	<array>
`)
	for _, a := range append([]string{c.Bin, "tick"}, c.args()...) {
		b.WriteString("\t\t<string>" + esc(a) + "</string>\n")
	}
	logPath := filepath.Join(c.Logs, "launchd.log")
	fmt.Fprintf(&b, `	</array>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>%s</string>
	</dict>
	<key>StartInterval</key>
	<integer>%d</integer>
	<key>RunAtLoad</key>
	<true/>
	<key>StandardOutPath</key>
	<string>%s</string>
	<key>StandardErrorPath</key>
	<string>%s</string>
</dict>
</plist>
`, esc(c.Path), int(c.Every.Seconds()), esc(logPath), esc(logPath))
	return b.String()
}

func install(ctx context.Context, c *config, x runner, w io.Writer) error {
	if c.Project == "" {
		return fmt.Errorf("no -project: run it from a checkout of %s, or name one", c.Repo)
	}
	if _, err := os.Stat(c.Bin); err != nil {
		return fmt.Errorf("%s: build it first (make sweep-install does): %w", c.Bin, err)
	}
	path, err := plistPath(c)
	if err != nil {
		return err
	}
	for _, dir := range []string{filepath.Dir(path), c.Logs, c.State} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	if err := os.WriteFile(path, []byte(plist(c)), 0o644); err != nil {
		return err
	}
	domain := fmt.Sprintf("gui/%d", os.Getuid())
	_, _ = x.out(ctx, "", "", "launchctl", "bootout", domain+"/"+c.label())
	if _, err := x.out(ctx, "", "", "launchctl", "bootstrap", domain, path); err != nil {
		return err
	}
	fmt.Fprintf(w, "installed %s\n  agent  %s\n  logs   %s\n  state  %s\n  clone  %s\n", c.label(), path, c.Logs, c.State, c.Work)
	return nil
}

// uninstall unloads and removes the agent. The logs, the state and the clone stay; a sweep
// that is running is left to finish.
func uninstall(ctx context.Context, c *config, x runner, w io.Writer) error {
	path, err := plistPath(c)
	if err != nil {
		return err
	}
	_, _ = x.out(ctx, "", "", "launchctl", "bootout", fmt.Sprintf("gui/%d/%s", os.Getuid(), c.label()))
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	fmt.Fprintf(w, "removed %s; the logs (%s), the state and the clone stay\n", c.label(), c.Logs)
	return nil
}
