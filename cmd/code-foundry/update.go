package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// updateChannel is the release channel `code-foundry update` follows: the --channel
// flag, else the update.channel setting read from the settings file (the daemon need not
// run).
func updateChannel(flag string) (update.Channel, error) {
	if flag != "" {
		if flag != string(update.ChannelStable) && flag != string(update.ChannelTip) {
			return "", fmt.Errorf("--channel: want stable or tip, got %q", flag)
		}
		return update.Channel(flag), nil
	}
	p, err := paths.Resolve()
	if err != nil {
		return "", err
	}
	return update.ParseChannel(settings.Read(filepath.Join(p.Home(), settings.FileName)).Update.Channel), nil
}

// releaseTools are what finds a release of repo, or in the local directory dir, and what
// installs it. Both run the gh of advanced.gh_path, read from the settings file as
// updateChannel reads the channel.
func releaseTools(repo, dir string) (update.Source, update.ScriptInstaller, error) {
	p, err := paths.Resolve()
	if err != nil {
		return nil, update.ScriptInstaller{}, err
	}
	gh := settings.ExpandedPath(settings.Read(filepath.Join(p.Home(), settings.FileName)).Advanced.GhPath)
	inst := update.ScriptInstaller{Repo: repo, ReleaseDir: dir, Gh: gh}
	switch {
	case dir != "":
		return update.DirSource{Dir: dir}, inst, nil
	case repo != "":
		return &update.GhSource{Repo: repo, Gh: gh, UserAgent: "code-foundry/" + version.Version}, inst, nil
	}
	return nil, inst, errors.New("this build has no release repository; set " + version.EnvReleaseRepo + "=owner/name")
}

// runUpdate is `code-foundry update` (also `code-foundry --update`). With a daemon
// running it hands the update to the daemon: the daemon downloads and stages it, and
// `code-foundry app restart` installs it while restarting the daemon and the app
// together, so neither ever runs against the other's new version. With no daemon running
// nothing can get out of step, so it runs the embedded installer attached to this
// terminal (it can prompt) and installs at once.
func runUpdate(ctx context.Context, cl *cli, args []string) error {
	fs := cl.newFlagSet("update")
	tag := fs.String("version", "", "install this release (vX.Y.Z) instead of the latest")
	force := fs.Bool("force", false, "reinstall even if already up to date")
	yes := fs.Bool("yes", false, "do not prompt")
	channelFlag := fs.String("channel", "", "release channel to follow: stable or tip (default: the update.channel setting)")
	if err := cl.parseFlags(fs, args); err != nil {
		return quietHelp(err)
	}
	channel, err := updateChannel(*channelFlag)
	if err != nil {
		return err
	}

	daemon := runningDaemon(ctx)
	var direct string // why a running daemon is not doing the update
	if daemon != nil {
		why, err := cl.updateViaDaemon(ctx, daemon, *tag, *channelFlag, *force)
		if why == "" || err != nil {
			return err
		}
		direct = why
	}

	src, inst, err := releaseTools(version.Repo(), version.ReleaseDir())
	if err != nil {
		return err
	}

	// Compare against the install this CLI runs from, else (a dev CLI) the default app
	// directory the installer would use.
	installed := version.Version
	appDir := update.RunningInstall()
	target := appDir
	if target == "" {
		target = update.DefaultAppDir()
	}
	if v, err := update.InstalledVersion(target); err == nil && update.IsSemver(v) {
		installed = v
	} else if appDir == "" {
		installed = "(not installed)"
	}
	if *tag == "" {
		latest, err := src.Latest(ctx, channel)
		if errors.Is(err, update.ErrNoRelease) {
			fmt.Fprintf(cl.stdout, "No %s release has been published yet (%v).\n", channel, err)
			return nil
		}
		if err != nil {
			return fmt.Errorf("check latest release: %w", err)
		}
		*tag = latest
	}
	if !update.IsSemver(*tag) {
		return fmt.Errorf("not a release version: %q", *tag)
	}
	if !*force && update.IsSemver(installed) && !update.Newer(*tag, installed) {
		fmt.Fprintf(cl.stdout, "Code Foundry %s is up to date (latest %s release %s).\n", installed, channel, *tag)
		return nil
	}
	if direct != "" {
		fmt.Fprintf(cl.stdout, "Installing directly (%s); the running app and daemon keep their version until restarted.\n", direct)
	}
	fmt.Fprintf(cl.stdout, "Updating Code Foundry %s -> %s\n", installed, *tag)

	inst.Stdin, inst.Stdout, inst.Stderr = os.Stdin, cl.stdout, cl.stderr
	if appDir != "" {
		// Update this install, wherever it is.
		inst.AppDir = appDir
	}
	home, _ := os.UserHomeDir()
	inst.Args = append(inst.Args, installerShellArgs(appDir, target, filepath.Join(home, paths.DirName, "app"))...)
	if *yes {
		inst.Args = append(inst.Args, "--yes")
	}
	if *force {
		inst.Args = append(inst.Args, "--force")
	}
	if err := inst.InstallFull(ctx, *tag, nil); err != nil {
		return err
	}
	if daemon != nil {
		cl.afterUpdate(ctx, daemon)
	}
	return nil
}

// installerShellArgs are the installer flags that keep it off the user's shell setup
// (the ~/.local/bin/code-foundry link and ~/.zshrc): set for an update of an existing
// install (appDir), whose first install set them up and whose link may point at another
// install, and for an install anywhere but defaultTarget, the default home's app
// directory (a dev CLI run with CODE_FOUNDRY_HOME or CODE_FOUNDRY_APP_DIR pointing at a
// scratch home must not take over the user's code-foundry command). target is where
// the installer installs.
func installerShellArgs(appDir, target, defaultTarget string) []string {
	if appDir != "" || filepath.Clean(target) != filepath.Clean(defaultTarget) {
		return []string{"--skip-link", "--skip-path"}
	}
	return nil
}

// runningDaemon returns a client of the daemon running for this home, or nil when none
// answers (it does not start one).
func runningDaemon(ctx context.Context) *client.Client {
	p, err := paths.Resolve()
	if err != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	c := client.New(p)
	if _, err := c.Ping(ctx); err != nil {
		return nil
	}
	return c
}

// updateViaDaemon hands the update to the running daemon: check, download, follow the
// download's progress, then point at `app restart`. It returns why, without doing
// anything, when the daemon cannot do what was asked (a version or channel it does not
// offer, --force, updates off in the daemon): the caller then installs directly.
func (cl *cli) updateViaDaemon(ctx context.Context, c *client.Client, tag, channelFlag string, force bool) (why string, err error) {
	app, err := cl.appStatusOf(ctx, c, true)
	if unknownName(err, "app.status") {
		// A daemon from before app.status (it still runs after an install of a newer CLI).
		return "the running daemon is an older one", nil
	}
	if err != nil {
		return "", fmt.Errorf("check latest release: %w", err)
	}
	st := app.Update
	switch {
	case !st.Enabled:
		why = "the running daemon does not update itself"
	case force:
		why = "--force reinstalls"
	case channelFlag != "" && channelFlag != string(st.Channel):
		why = "the running daemon follows the " + string(st.Channel) + " channel"
	case tag != "" && tag != st.TargetVersion:
		why = "the running daemon offers " + cmp.Or(st.TargetVersion, "nothing newer")
	}
	if why != "" {
		return why, nil
	}

	target := st.TargetVersion
	switch st.State {
	case "available", "failed":
		fmt.Fprintf(cl.stdout, "Downloading Code Foundry %s (running %s)\n", target, st.CurrentVersion)
		// app.update downloads at once what is known to be there.
		if _, err := c.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: "app.update", Context: cl.listContext()})); err != nil {
			return "", fmt.Errorf("download %s: %w", target, err)
		}
		st.State = "downloading"
	case "downloading":
		fmt.Fprintf(cl.stdout, "The daemon is already downloading Code Foundry %s\n", target)
	case "installed", "restart-required":
		fmt.Fprintf(cl.stdout, "Code Foundry %s is installed; the app and the daemon (%s) run the old version until you restart Code Foundry:\n  code-foundry app restart\n", target, st.CurrentVersion)
		return "", nil
	case "downloaded":
		// Below.
	default:
		msg := "Code Foundry " + st.CurrentVersion + " is up to date"
		if l := st.LatestVersion; l != "" {
			msg += " (latest " + string(st.Channel) + " release " + l + ")"
		}
		fmt.Fprintln(cl.stdout, msg+".")
		return "", nil
	}
	if st.State == "downloading" {
		if st, err = cl.followDownload(ctx, c); err != nil {
			return "", err
		}
	}
	if st.State != "downloaded" {
		return "", fmt.Errorf("downloading %s failed: %s", target, cmp.Or(st.FailureReason, "the updater is "+string(st.State)))
	}
	fmt.Fprintf(cl.stdout, "Downloaded %s. Nothing has changed on disk yet. Install it and restart Code Foundry\n", st.TargetVersion)
	fmt.Fprintf(cl.stdout, "(the app and the daemon update together; %s) with:\n", activeThreads(restartCostOf(ctx, c)))
	fmt.Fprintf(cl.stdout, "  code-foundry app restart\n")
	return "", nil
}

// appStatusOf is the app.status of the daemon behind c; fresh asks GitHub for the newest
// version first.
func (cl *cli) appStatusOf(ctx context.Context, c *client.Client, fresh bool) (pageapi.AppStatus, error) {
	var out pageapi.AppStatus
	req := &v1.InvokeCommandRequest{Name: "app.status", Context: cl.listContext()}
	if fresh {
		req.Args = map[string]string{"fresh": "true"}
	}
	res, err := c.Command.Invoke(ctx, connect.NewRequest(req))
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal([]byte(res.Msg.GetResultJson()), &out); err != nil {
		return out, fmt.Errorf("app.status: %w", err)
	}
	return out, nil
}

// unknownName: err is a daemon's answer that it has no command name, as a daemon older than
// this CLI answers for a name that came after it.
func unknownName(err error, name string) bool {
	return connect.CodeOf(err) == connect.CodeNotFound && strings.Contains(err.Error(), fmt.Sprintf("%s %q", command.ErrUnknownCommand, name))
}

// followDownload prints the daemon's download progress until the state leaves
// downloading and returns the status it ended in.
func (cl *cli) followDownload(ctx context.Context, c *client.Client) (pageapi.UpdateStatus, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	w, err := c.Command.Watch(ctx, connect.NewRequest(&v1.WatchCommandRequest{Name: "app.status", Context: cl.listContext()}))
	if err != nil {
		return pageapi.UpdateStatus{}, fmt.Errorf("watch the download: %w", err)
	}
	defer func() { _ = w.Close() }()
	var last string
	for w.Receive() {
		m := w.Msg()
		if m.GetError() != "" {
			// With its code, as watch.go keeps it: --json names why.
			return pageapi.UpdateStatus{}, &failure{code: pageapi.ErrorCode(cmp.Or(m.GetCode(), string(pageapi.Failed))), msg: "watch the download: " + m.GetError()}
		}
		if m.GetDataJson() == "" {
			continue // a heartbeat
		}
		var app pageapi.AppStatus
		if err := json.Unmarshal([]byte(m.GetDataJson()), &app); err != nil {
			return pageapi.UpdateStatus{}, fmt.Errorf("watch the download: %w", err)
		}
		st := app.Update
		if st.State != "downloading" {
			return st, nil
		}
		if p := st.Progress; p != "" && p != last {
			fmt.Fprintln(cl.stdout, p)
			last = p
		}
	}
	if err := w.Err(); err != nil {
		return pageapi.UpdateStatus{}, fmt.Errorf("watch the download: %w", err)
	}
	return pageapi.UpdateStatus{}, errors.New("watch the download: the daemon closed the stream")
}

// restartCostOf is what restarting the daemon behind c would cut off (nothing when the
// thread list is unavailable).
func restartCostOf(ctx context.Context, c *client.Client) command.RestartCost {
	// Only threads working, waiting on an answer or running background work lose
	// anything to the restart; an idle one starts again with its next message.
	// Every thread (thread.list leaves archived ones out and stops at 50 by default).
	res, err := c.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: "thread.list",
		Args: map[string]string{"all": "true", "limit": "0"}}))
	if err != nil {
		return command.RestartCost{}
	}
	var list v1.ListThreadsResponse
	if protojson.Unmarshal([]byte(res.Msg.GetResultJson()), &list) != nil {
		return command.RestartCost{}
	}
	return command.RestartCostOf(list.GetThreads())
}

// afterUpdate follows a direct install while a daemon runs: it tells the daemon to
// re-check, so the app shows the install, and says what still runs the old version and
// how to restart it (`app restart`).
func (cl *cli) afterUpdate(ctx context.Context, c *client.Client) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	ping, err := c.Ping(ctx)
	if err != nil {
		return
	}
	_, _ = cl.appStatusOf(ctx, c, true)
	fmt.Fprintf(cl.stdout, "\nThe app and the daemon (pid %d, %s, %s) keep running the old version\n", ping.GetPid(), ping.GetVersion(), activeThreads(restartCostOf(ctx, c)))
	fmt.Fprintf(cl.stdout, "until you restart Code Foundry (Restart Now in the app, or palette: Restart Code Foundry):\n")
	fmt.Fprintf(cl.stdout, "  code-foundry app restart\n")
}

// activeThreads is the note of what a restart would cut off: "nothing running", or
// "restarting cuts off 1 thread working or waiting on you and 1 background shell"
// (command.RestartCost).
func activeThreads(c command.RestartCost) string {
	if c.Threads == 0 {
		return "nothing running"
	}
	return "restarting cuts off " + c.String()
}
