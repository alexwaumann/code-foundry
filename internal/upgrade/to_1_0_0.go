package upgrade

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"github.com/BurntSushi/toml"
)

// to100 are the steps for a home from before 1.0.0.
var to100 = []Step{
	{
		To: "1.0.0", Name: "default-model",
		Does: "Threads start on Opus 5.5 where the settings still name an older default",
		Run:  defaultModel,
	},
	// Required: the stores of 1.0.0 open the artifacts folder. Without the move they would take
	// the user's pages for none, make a new folder beside them, and find what hangs on their paths
	// no longer. A failure puts everything back, and stops the start with the reason.
	{
		To: "1.0.0", Name: "artifacts-folder", Required: true,
		Does: "Your pages move to the artifacts folder, with their trust, what they stored and their keys, and the old path still leads there",
		Run:  artifactsFolder, // artifacts.go
	},
	// One step for each area of the 1.0.0 names, with that area's table, so that a home that ran
	// an earlier area's step on a tip build still gets the next area's.
	{
		To: "1.0.0", Name: "keys-window",
		Does: "Keys you changed for the window's commands (pane, tab, help) follow them to their new names",
		Run:  renameKeys(keysWindow),
	},
	{
		To: "1.0.0", Name: "keys-github",
		Does: "Keys you changed for the pull request commands follow them to their new names",
		Run:  renameKeys(keysGitHub),
	},
	{
		To: "1.0.0", Name: "keys-app",
		Does: "Keys you changed for the app's commands (settings, theme, dictation, app, daemon) follow them to their new names",
		Run:  renameKeys(keysApp),
	},
	{
		To: "1.0.0", Name: "keys-plugins",
		Does: "Keys you changed for the plugin, skill and MCP commands follow them to their new names",
		Run:  renameKeys(keysPlugins),
	},
	{
		To: "1.0.0", Name: "keys-projects",
		Does: "Keys you changed for the project, workspace and worktree commands follow them to their new names",
		Run:  renameKeys(keysProjects),
	},
	{
		To: "1.0.0", Name: "keys-files",
		Does: "Keys you changed for the commands of files, diffs, actions and terminals follow them to their new names",
		Run:  renameKeys(keysFiles),
	},
	{
		To: "1.0.0", Name: "keys-work",
		Does: "Keys you changed for the thread commands (snooze, next thread, search, thread info, a new thread in a tab, asking for a theme) follow them to their new names",
		Run:  renameKeys(keysWork),
	},
	// A step of its own, after keys-work: file.save was renamed after a tip build ran those.
	{
		To: "1.0.0", Name: "keys-file-save",
		Does: "A key you changed for Save File follows it to its new name",
		Run:  renameKeys(keysFileSave),
	},
	{
		To: "1.0.0", Name: "pull-requests-preview",
		Does: "If you chose the Pull Requests Preview for the pull request views, they go back to Code Foundry's own, which it became",
		Run:  previewViews,
	},
}

// previewViews: the pull requests preview became the built-in of the pull request views, as the
// package pull-requests. A choice of the preview names a package that is gone, and the window would
// say so above the built-in: it goes, and the built-in draws them as the app's own. A choice of
// another plugin stays, and only the line of a choice goes, as defaultModel takes its own.
func previewViews(ctx context.Context, h *Home) error {
	path := filepath.Join(h.Paths.Home(), "settings.toml")
	text, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	// without is what the file sets besides the choices of the preview, and how many there are.
	without := func(text []byte) (doc map[string]any, chosen int, err error) {
		if err := toml.Unmarshal(text, &doc); err != nil {
			return nil, 0, err
		}
		plugins, ok := doc["plugins"].(map[string]any)
		if !ok {
			return doc, 0, nil
		}
		for _, key := range []string{"pull_requests_view", "pull_request_view"} {
			if v, ok := plugins[key].(string); ok && strings.HasPrefix(v, "plugin.pull-requests-preview.") {
				delete(plugins, key)
				chosen++
			}
		}
		if len(plugins) == 0 {
			delete(doc, "plugins")
		}
		return doc, chosen, nil
	}
	rest, chosen, err := without(text)
	if err != nil {
		return err
	}
	next := text
	for chosen > 0 {
		lines := bytes.SplitAfter(next, []byte("\n"))
		took := false
		for i, line := range lines {
			if !bytes.Contains(line, []byte("plugin.pull-requests-preview.")) {
				continue
			}
			candidate := bytes.Join(slices.Delete(slices.Clone(lines), i, i+1), nil)
			if left, n, err := without(candidate); err != nil || n != chosen-1 || !reflect.DeepEqual(left, rest) {
				continue
			}
			next, chosen, took = candidate, chosen-1, true
			break
		}
		if !took {
			h.Log.Warn("upgrade: a choice of the pull requests preview shares its line with other settings, so it stays; choose the view again in Settings", "path", path)
			break
		}
	}
	if bytes.Equal(next, text) {
		return nil
	}
	if err := h.Backup(ctx, path); err != nil {
		return err
	}
	return h.Replace(path, next)
}

// keysWindow are the commands of the area "Window" (space, pane, tab, layout, help, url) that
// 1.0.0 renamed and a key could run, and the call that a key runs now: the call of a row where
// internal/command's renamed has a <placeholder> for a person to fill in. Those that no key could
// run (space.list, space.switch, tab.list, view.open.url) are left out. The next area writes its
// own table like it, from its lines of renamed and its rows, adds a step "keys-<area>" above, and
// names the table in TestKeyTablesAreCommandsNames. Commands that no key could run need no step:
// those that 1.0.0 renamed of ember, search and memory were all NoKeybinding.
var keysWindow = map[string]string{
	"pane.focus.down":  "pane.focus down",
	"pane.focus.left":  "pane.focus left",
	"pane.focus.right": "pane.focus right",
	"pane.focus.up":    "pane.focus up",
	"pane.move.down":   "pane.move down",
	"pane.move.left":   "pane.move left",
	"pane.move.right":  "pane.move right",
	"pane.move.up":     "pane.move up",
	"pane.split":       "tab.move --edge right",
	"tab.auto-name":    "tab.rename --auto",
	"tab.close-others": "tab.close --others",
	"tab.next":         "tab.focus next",
	"tab.previous":     "tab.focus previous",
	"thread.close":     "tab.close --thread active",
	"view.help":        "help.open",
}

// keysGitHub are the commands of the area "GitHub" (pr) that 1.0.0 renamed and a key could run,
// as keysWindow is for the window's. pr.open kept its name, and its key now opens the tab of a
// pull request that a number names: a key ran it for the branch's on GitHub, which its row does.
// Those that need a pull request named by its number (pr.ask, pr.checks, view.open.pr and the
// like) are left out: no key could run them, as a key gives no number.
var keysGitHub = map[string]string{
	"pr.open":           "pr.open --browser",
	"view.pullrequests": "pr.dashboard.open",
}

// keysApp are the commands of the area "App" (settings, theme, dictation, notification, app,
// daemon) that 1.0.0 renamed and a key could run, and the call that a key runs now. Two old names
// that became one call give it the key that comes first in the file; the other stays, and Settings
// says what it is called now. Left out: theme.reset, which reset the slot in use and is now a row
// for each slot, so a key on it stays for the user to move; and what no key could run (the
// notification commands, ui.*, the reads, ember.enable and .disable, dictation.hold).
var keysApp = map[string]string{
	"app.relaunch":              "app.restart --window",
	"app.update.check":          "app.update",
	"daemon.restart":            "app.restart",
	"dictation.download":        "dictation.model.download",
	"dictation.download.cancel": "dictation.model.remove",
	"dictation.hold.pause":      "dictation.hold-key --paused",
	"dictation.hold.resume":     "dictation.hold-key --paused=false",
	"dictation.remove":          "dictation.model.remove",
	"theme.duplicate":           "theme.open --copy",
	"theme.edit":                "theme.open",
	"theme.pick":                "theme.open",
	"theme.set-dark":            "theme.set",
	"theme.set-light":           "theme.set",
	"theme.set-scheme":          "settings.set appearance.theme",
	"view.settings":             "settings.open",
}

// keysPlugins are the commands of the area "Artifacts and plugins" (artifact, page, plugin, skill,
// mcp) that 1.0.0 renamed and a key could run, as keysApp is for the app's: a key on one that needs
// a name opens the palette, which asks for it. Left out: skill.remove, which is gone, and what
// was NoKeybinding (plugin.skills.*, the reads, surface.open and the like).
var keysPlugins = map[string]string{
	"plugin.dev":           "plugin.install --enable",
	"plugin.disable":       "plugin.enable --enabled=false",
	"skill.disable":        "skill.enable --enabled=false",
	"skill.refresh":        "skill.search --fresh",
	"thread.mcp-reconnect": "mcp.reconnect",
	"view.open.mcp":        "mcp.open",
}

// keysProjects are the commands of the area "Projects" (project, workspace, worktree, git) that
// 1.0.0 renamed and a key could run, as keysWindow is for the window's. project.clone and
// project.add-workspace lost their palette rows, since a row has to give a value: their keys run
// the commands that took them in, which ask for the rest. workspace.add-project,
// workspace.remove-project and workspace.set-primary are left out: workspace.edit, which took them
// in, has one row only (the root's), and a key on it could not say which part it changes.
// thread.checkouts and ui.focus.project were NoKeybinding.
var keysProjects = map[string]string{
	"project.add-workspace":    "workspace.new",
	"project.branch.delete":    "git.branch.delete",
	"project.clone":            "project.add",
	"project.create":           "project.new",
	"project.files.include":    "project.edit active",
	"project.git.init":         "git.init",
	"project.github.publish":   "project.publish",
	"project.refresh":          "git.fetch --project active",
	"project.unregister":       "project.remove",
	"project.worktree.cleanup": "worktree.cleanup",
	"project.worktree.new":     "worktree.new",
	"project.worktree.remove":  "worktree.delete",
	"view.projects":            "project.open",
	"workspace.set-root":       "workspace.edit active",
}

// keysFiles are the commands of the area "Code" (file, diff, action, terminal) that 1.0.0 renamed
// and a key could run, as keysWindow is for the window's. terminal.close, terminal.kill and
// terminal.remove ran on the terminal with the keyboard, and so does terminal.remove now; so
// did terminal.rerun, and terminal.send does. Those that a key could not run, since they need
// a value that no key gives (view.open.*, workspace.open.editor's app, action.wait's run), are
// left out.
var keysFiles = map[string]string{
	"file.find":              "file.goto",
	"file.find.text":         "file.goto --text",
	"file.search":            "view.find file",
	"file.search.next":       "view.find file next",
	"file.search.previous":   "view.find file previous",
	"settings.reveal":        "file.open-in --app com.apple.finder --settings",
	"terminal.close":         "terminal.remove",
	"terminal.find":          "view.find terminal",
	"terminal.find.next":     "view.find terminal next",
	"terminal.find.previous": "view.find terminal previous",
	"terminal.kill":          "terminal.remove",
	"terminal.new-free":      "terminal.new --no-thread",
	"terminal.rerun":         "terminal.send",
	"terminal.reset":         "terminal.new --replace active",
	"workspace.reveal":       "file.open-in --app com.apple.finder",
	"worktree.open.editor":   "file.open-in",
	"worktree.reveal":        "file.open-in --app com.apple.finder",
}

// keysWork are the commands of the area "Work" (thread, composer, usage) that 1.0.0 renamed and a
// key could run, as keysWindow. Those that no key could run are left out: thread.budget,
// thread.label, thread.workspace, thread.setup.*, thread.stop-waiting, thread.unsnooze,
// thread.move.open, thread.focus, thread.agent.open, thread.new-like and view.visual had no
// keybinding, and their calls are none that a key runs. theme.ask is the row Ask the Model for a
// Theme of composer.open.
var keysWork = map[string]string{
	"composer.new":           "composer.open",
	"theme.ask":              "composer.open --no-project --text 'Make a color theme for Code Foundry and apply it: '",
	"search.open":            "thread.goto --text",
	"thread.finished.next":   "thread.next done",
	"thread.needs.next":      "thread.next waiting",
	"thread.previous":        "thread.next --back",
	"thread.regenerate-name": "thread.rename --auto",
	"thread.run-in":          "thread.move --pick",
	"thread.set-effort":      "thread.edit --effort medium",
	"thread.set-mode":        "thread.edit --permission auto",
	"thread.set-model":       "thread.edit --model claude-opus-5-5[1m]",
	"thread.snooze.default":  "thread.snooze --snoozed",
	"view.thread-diff":       "thread.diff",
	"view.thread-info":       "thread.info",
	"view.usage":             "usage.open",
}

// keysFileSave is file.save, cmd+S in a File tab, which became file.write when the daemon came
// to hold the unsaved text that it saves.
var keysFileSave = map[string]string{
	"file.save": "file.write",
}

// defaultModel takes the default model of new threads out of a settings file that still has an
// old default: Sonnet 5.5, or a retired Sonnet, each the default in its time. Such a file
// follows the app's default from then on. Any other model was picked and stays, also Haiku 4.5,
// which 1.0.0 reads as Sonnet 5.5.
//
// Tip builds before 1.0.0 did this in the settings store and recorded it beside the file. Where
// they have, a Sonnet in the file was picked since.
func defaultModel(ctx context.Context, h *Home) error {
	path := filepath.Join(h.Paths.Home(), "settings.toml")
	cleared, err := os.ReadFile(path + ".cleared")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if slices.Contains(strings.Fields(string(cleared)), "threads.default_model-opus-5-5-2026-12") {
		return nil
	}
	text, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	// without is what the file sets besides the default model, and model what it sets that to.
	without := func(text []byte) (doc map[string]any, model any, err error) {
		if err := toml.Unmarshal(text, &doc); err != nil {
			return nil, nil, err
		}
		if threads, ok := doc["threads"].(map[string]any); ok {
			model = threads["default_model"]
			delete(threads, "default_model")
			if len(threads) == 0 {
				delete(doc, "threads")
			}
		}
		return doc, model, nil
	}
	rest, model, err := without(text)
	if err != nil {
		return err
	}
	if !slices.Contains([]any{"claude-sonnet-5-5[1m]", "claude-sonnet-5[1m]", "claude-sonnet-4-6[1m]"}, model) {
		return nil
	}
	// The user may have written the file, with comments: only the line goes, which is the one
	// without which the file sets all the same but the model.
	lines := bytes.SplitAfter(text, []byte("\n"))
	for i, line := range lines {
		if !bytes.Contains(line, []byte("default_model")) {
			continue
		}
		next := bytes.Join(slices.Delete(slices.Clone(lines), i, i+1), nil)
		if left, model, err := without(next); err != nil || model != nil || !reflect.DeepEqual(left, rest) {
			continue
		}
		if err := h.Backup(ctx, path); err != nil {
			return err
		}
		return h.Replace(path, next)
	}
	h.Log.Warn("upgrade: the default model shares its line with other settings, so it stays; take it out by hand to follow the app's default", "path", path, "model", model)
	return nil
}
