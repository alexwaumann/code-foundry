package command

import (
	"fmt"
	"maps"
	"slices"
)

// renamed is what the names from before 1.0.0 are called now: old name -> the call to make
// instead, as a person writes it, with <what the caller fills in>. An argument that has another
// name now is "name --old-argument" -> "name --argument".
//
// It is looked up whenever a name is not there, for as long as somebody can still have the old
// one: threads that were open during the update, skills, scripts, saved project actions. `make
// check` finds the names of it that are left in the frontend, the skills and the docs
// (cmd/namelint). Whoever renames a command adds its line under its area, which keeps the lines
// of areas that are worked on side by side apart, and a step of internal/upgrade with a copy of
// those that a key could run, which renames the keys that a user has changed ("keys-window" in
// to_1_0_0.go). A command that is there under its old name but
// lost an argument has a line for that; internal/command/all's test knows the names of 0.x and
// says which has none.
var renamed = map[string]string{
	// Work: thread, composer, ember, search, memory, usage.
	"composer.new":                 "composer.open",
	"ember.board":                  "ember.task.list",
	"ember.followup.decide":        "ember.followup.answer <id> <allow or deny>",
	"ember.memory.forget":          "ember.memory.remove",
	"ember.remember":               "ember.memory.add <fact> --kind <kind>",
	"ember.task.cancel":            "ember.task.edit <task> --state cancelled --outcome <why>",
	"ember.task.get":               "ember.task.list <task>",
	"ember.task.revise":            "ember.task.edit --receipt <receipt>",
	"ember.task.update":            "ember.task.edit",
	"memory.clear":                 "memory.remove --all",
	"memory.get":                   "memory.list",
	"search.agent":                 "search.start",
	"search.clear":                 "search.remove --all",
	"search.find":                  "search.record",
	"search.forget":                "search.remove <search>",
	"search.get":                   "search.list <search>",
	"search.open":                  "thread.goto --text",
	"search.open-hit":              "search.seen <search> --hit <hit>",
	"search.promote --id":          "search.promote --search",
	"search.recent":                "search.list",
	"search.stop --id":             "search.stop --search",
	"thread.agent.open":            "thread.open <thread> --agent <run>",
	"thread.agents --id":           "thread.agents --thread",
	"thread.archive --id":          "thread.archive --thread",
	"thread.archive --ids":         "thread.archive <threads, comma-separated>",
	"thread.ask --id":              "thread.ask --thread",
	"thread.budget":                "thread.edit --budget <usd>",
	"thread.compact --id":          "thread.compact --thread",
	"thread.finished.next":         "thread.next done",
	"thread.focus":                 "thread.open <thread> --focus",
	"thread.fork --id":             "thread.fork --thread",
	"thread.get":                   "thread.list <thread>",
	"thread.info --id":             "thread.info --thread",
	"thread.item":                  "thread.read <thread> --item <item>",
	"thread.interrupt --id":        "thread.interrupt --thread",
	"thread.label":                 "thread.edit --add-label <labels> --remove-label <labels>",
	"thread.list --ids":            "thread.list <threads, comma-separated>",
	"thread.message.cancel --id":   "thread.message.cancel --thread",
	"thread.message.resend --id":   "thread.message.resend --thread",
	"thread.move --id":             "thread.move --thread",
	"thread.move --to":             "thread.move <project or workspace>",
	"thread.move --pick":           "thread.move --ask",
	"thread.move.open":             "thread.move --ask",
	"thread.needs.next":            "thread.next waiting",
	"thread.new-like":              "thread.new --like <thread>",
	"thread.open --id":             "thread.open --thread",
	"thread.open --split":          "thread.open --beside",
	"thread.pass-up --id":          "thread.pass-up --thread",
	"thread.pin --id":              "thread.pin --thread",
	"thread.previous":              "thread.next --back",
	"thread.project.add --id":      "thread.project.add --thread",
	"thread.project.remove --id":   "thread.project.remove --thread",
	"thread.prompts":               "thread.search --role user",
	"thread.read --id":             "thread.read --thread",
	"thread.read --role":           "thread.read --kinds <user-message, assistant-text, ...>",
	"thread.removed":               "thread.list --removed only",
	"thread.regenerate-name":       "thread.rename --auto",
	"thread.remove --id":           "thread.remove --thread",
	"thread.remove --ids":          "thread.remove <threads, comma-separated>",
	"thread.rename --id":           "thread.rename --thread",
	"thread.report --id":           "thread.report --thread",
	"thread.reports":               "thread.list --report <status, or any>",
	"thread.respond --id":          "thread.respond --thread",
	"thread.restart --id":          "thread.restart --thread",
	"thread.run-in":                "thread.move <project>",
	"thread.send --id":             "thread.send --thread",
	"thread.set-effort":            "thread.edit --effort <effort>",
	"thread.set-mode":              "thread.edit --permission <permission>",
	"thread.set-model":             "thread.edit --model <model>",
	"thread.setup.cancel":          "thread.interrupt",
	"thread.setup.discard --id":    "thread.setup.discard --thread",
	"thread.setup.retry":           "thread.restart",
	"thread.shell.stop --id":       "thread.shell.stop --thread",
	"thread.snooze --id":           "thread.snooze --thread",
	"thread.snooze --ids":          "thread.snooze <threads, comma-separated>",
	"thread.snooze --on":           "thread.snooze --until",
	"thread.snooze --until-plugin": "thread.snooze --plugin",
	"thread.snooze --until-pr":     "thread.snooze --repo <owner/name> --number <number>",
	"thread.snooze.default":        "thread.snooze --snoozed",
	"thread.space.move --id":       "thread.space.move --thread",
	"thread.space.move --ids":      "thread.space.move <threads, comma-separated>",
	"thread.stop-waiting":          "thread.unsubscribe --all --shells",
	"thread.subscribe --id":        "thread.subscribe --thread",
	"thread.subscribe --pr":        "thread.subscribe --repo <owner/name> --number <number>",
	"thread.subscriptions --id":    "thread.subscriptions --thread",
	"thread.transcript":            "thread.read <thread>",
	"thread.unread --id":           "thread.unread --thread",
	"thread.unread --ids":          "thread.unread <threads, comma-separated>",
	"thread.unsnooze":              "thread.snooze --snoozed=false",
	"thread.unsubscribe --id":      "thread.unsubscribe --thread",
	"thread.unsubscribe --pr":      "thread.unsubscribe --repo <owner/name> --number <number>",
	"thread.usage":                 "usage.get",
	"thread.wait --id":             "thread.wait --thread",
	"thread.workspace":             "thread.edit --workspace <workspace>",
	"view.usage":                   "usage.open",
	"view.visual":                  "thread.visual.add",

	// Code: project, workspace, worktree, git, file, diff, action, terminal.
	// Projects (project, workspace, worktree, git), with the reads that went into them.
	"git.operation.get":        "worktree.list --worktree <worktree>",
	"git.operation.output":     "worktree.list --worktree <worktree>",
	"git.operations":           "worktree.list",
	"git.worktree":             "worktree.list --worktree <worktree>",
	"git.worktrees":            "worktree.list",
	"project.add-workspace":    "workspace.new --root <folder>",
	"project.branch.delete":    "git.branch.delete <branch> --project <project>",
	"project.clone":            "project.add --repo <repo>",
	"project.create":           "project.new",
	"project.files.include":    "project.edit <project> --include-ignored <patterns>",
	"project.get":              "project.list <project>",
	"project.open --workspace": "workspace.open <workspace>",
	"project.git.init":         "git.init",
	"project.github.publish":   "project.publish",
	"project.refresh":          "git.fetch --project <project>",
	"project.unregister":       "project.remove",
	"project.worktree.cleanup": "worktree.cleanup",
	"project.worktree.new":     "worktree.new",
	"project.worktree.remove":  "worktree.delete <worktree>",
	"repo.activity":            "project.list",
	"thread.checkouts":         "worktree.list --thread <thread>",
	"ui.focus.project":         "project.open --project <project> --worktree <worktree>",
	"view.projects":            "project.open",
	"workspace.add-project":    "workspace.edit <workspace> --add-project <project>",
	"workspace.get":            "workspace.list <workspace>",
	"workspace.remove-project": "workspace.edit <workspace> --remove-project <project>",
	"workspace.set-primary":    "workspace.edit <workspace> --primary <primary>",
	"workspace.set-root":       "workspace.edit <workspace> --root <folder>",

	// Files (file, diff, action, terminal), with the reads that went into them.
	"action.add --in-terminal":  "action.add --mode <terminal or background>",
	"action.edit --in-terminal": "action.edit --mode <terminal or background>",
	"action.get":                "action.list --action <action>",
	"action.run --background":   "action.run --mode background",
	"action.run --terminal":     "action.run --mode terminal",
	"action.run.get":            "action.runs --run <run>",
	"action.run.output":         "action.output <run>",
	"action.wait":               "action.output <run> --watch",
	"companion.focus":           "terminal.new --key <key>",
	"companion.open":            "terminal.new --key <key>",
	"companion.status":          "terminal.list --key <key>",
	"diff.show":                 "diff.open",
	"editor.icon":               "file.apps",
	"editor.list":               "file.apps",
	"editor.open":               "file.open-in",
	"file.export":               "file.write <path> --text <text>",
	"file.export --base64":      "file.write --contents",
	"file.find":                 "file.goto",
	"file.find.text":            "file.goto --text",
	"file.reveal":               "file.open-in --app com.apple.finder",
	"file.save":                 "file.write",
	"file.url":                  "file.stat <path>",
	// file.search, the find in a file's tab before 1.0.0 (view.find file now), is the name of
	// the read of the lines of files that contain a text, which has its command: it cannot also
	// answer for the old one. A key the user bound to it moves in the upgrade (keys-files).
	"file.search.next":       "view.find file next",
	"file.search.previous":   "view.find file previous",
	"pr.diff.show":           "diff.open --repo <repo> --number <number>",
	"settings.reveal":        "file.open-in --settings --app com.apple.finder",
	"terminal.close":         "terminal.remove <terminal>",
	"terminal.find":          "view.find terminal",
	"terminal.find.next":     "view.find terminal next",
	"terminal.find.previous": "view.find terminal previous",
	"terminal.get":           "terminal.list --terminal <terminal>",
	"terminal.kill":          "terminal.remove <terminal>",
	"terminal.new --quick":   "terminal.quick --run <command>",
	"terminal.new-free":      "terminal.new --no-thread",
	"terminal.open --id":     "terminal.open <terminal>",
	"terminal.remove --id":   "terminal.remove <terminal>",
	"terminal.rerun":         "terminal.send <terminal> --run <command>",
	"terminal.reset":         "terminal.new --replace <terminal>",
	"view.open.diff":         "diff.open",
	"view.open.file":         "file.open",
	"view.open.gallery":      "file.open --images <images> --title <title>",
	"workspace.open.editor":  "file.open-in --workspace <workspace> --app <app>",
	"workspace.reveal":       "file.open-in --workspace <workspace> --app com.apple.finder",
	"worktree.open.editor":   "file.open-in",
	"worktree.reveal":        "file.open-in --app com.apple.finder",

	// GitHub: pr.
	"pr.ask":                   "pr.task <repo> <number> ask --text <question>",
	"pr.auto-merge --head-sha": "pr.auto-merge --head",
	"pr.checks":                "pr.get",
	"pr.explain":               "pr.task <repo> <number> explain",
	"pr.fix.findings":          "pr.task <repo> <number> findings",
	"pr.merge --head-sha":      "pr.merge --head",
	"pr.ready":                 "pr.draft --draft=false",
	"pr.refresh":               "pr.get --fresh",
	"pr.reopen":                "pr.close --closed=false",
	"pr.review --head-sha":     "pr.review --head",
	"pr.review.request":        "pr.request-review",
	"thread.pr.link --id":      "thread.pr.link --thread",
	"thread.pr.link --pick":    "thread.pr.link --ask",
	"thread.pr.link --pr":      "thread.pr.link <repo> <number>",
	"view.open.pr":             "pr.open",
	"view.pullrequests":        "pr.dashboard.open",

	// Artifacts and plugins: artifact, page, plugin, skill, mcp.
	"checkout.skills":              "skill.list",
	"page.trust.set":               "page.trust",
	"plugin.act --name":            "plugin.act --plugin",
	"plugin.act --surface":         "plugin.act --view",
	"plugin.browse":                "plugin.search",
	"plugin.copy":                  "plugin.new <name> --from <plugin>",
	"plugin.dev":                   "plugin.install <folder> --enable",
	"plugin.disable":               "plugin.enable <plugin> --enabled=false",
	"plugin.enable --name":         "plugin.enable --plugin",
	"plugin.environment":           "plugin.list <plugin>",
	"plugin.get":                   "plugin.list <plugin>",
	"plugin.install --refresh":     "plugin.install --fresh",
	"plugin.logs --name":           "plugin.logs --plugin",
	"plugin.menu":                  "command.list --menu thread --thread <thread>",
	"plugin.new --frontend":        "plugin.new --from pulse",
	"plugin.new --template":        "plugin.new --from",
	"plugin.open --name":           "plugin.open --plugin",
	"plugin.open --surface":        "plugin.open --view",
	"plugin.restart --name":        "plugin.restart --plugin",
	"plugin.secrets.delete --name": "plugin.secrets.delete --plugin",
	"plugin.secrets.list --name":   "plugin.secrets.list --plugin",
	"plugin.skills.disable":        "skill.enable <skill> --plugin <plugin> --enabled=false",
	"plugin.skills.enable":         "skill.enable <skill> --plugin <plugin>",
	"plugin.surface":               "plugin.check",
	"plugin.uninstall --name":      "plugin.uninstall --plugin",
	"plugin.update --name":         "plugin.update --plugin",
	"plugin.update --refresh":      "plugin.update --fresh",
	"plugin.wakes":                 "plugin.list <plugin>",
	"skill.disable":                "skill.enable <skill> --enabled=false",
	"skill.enable --name":          "skill.enable --skill",
	"skill.install --name":         "skill.install --skill",
	"skill.installed":              "skill.list",
	"skill.refresh":                "skill.search --fresh",
	"skill.registries":             "skill.search",
	"skill.search --refresh":       "skill.search --fresh",
	"skill.setup --name":           "skill.setup --skill",
	"skill.uninstall --name":       "skill.uninstall --skill",
	"skill.update --name":          "skill.update --skill",
	"surface.open":                 "plugin.open",
	"thread.mcp":                   "mcp.list",
	"thread.mcp-reconnect":         "mcp.reconnect <server>",
	"view.inline":                  "artifact.attach",
	"view.open.mcp":                "mcp.open",
	"view.open.page":               "page.open",

	// Window: space, pane, tab, layout, help, url.
	"pane.focus.down":     "pane.focus down",
	"pane.focus.left":     "pane.focus left",
	"pane.focus.right":    "pane.focus right",
	"pane.focus.up":       "pane.focus up",
	"pane.move --frac":    "pane.move --size",
	"pane.move.down":      "pane.move down",
	"pane.move.left":      "pane.move left",
	"pane.move.right":     "pane.move right",
	"pane.move.up":        "pane.move up",
	"pane.resize --sizes": "pane.resize <pane or split> <size>",
	"pane.resize --split": "pane.resize <pane or split> <size>",
	"pane.split":          "tab.move <tab> --edge right",
	"space.list":          "layout.get",
	"space.switch":        "space.focus",
	"tab.auto-name":       "tab.rename --auto",
	"tab.close-others":    "tab.close --others",
	"tab.list":            "layout.get",
	"tab.move --frac":     "tab.move --size",
	"tab.move --split":    "tab.move --beside",
	"tab.next":            "tab.focus next",
	"tab.previous":        "tab.focus previous",
	"thread.close":        "tab.close --thread <thread>",
	"view.help":           "help.open",
	"view.open.url":       "url.open",

	// App: settings, theme, dictation, notification, app, daemon, command.
	"app.relaunch":                   "app.restart --window",
	"app.update.check":               "app.update",
	"app.version":                    "app.status",
	"daemon.capabilities":            "command.list",
	"daemon.restart":                 "app.restart",
	"daemon.status":                  "app.status",
	"daemon.version":                 "app.status",
	"data.list":                      "command.list --kind read",
	"dictation.download":             "dictation.model.download",
	"dictation.download.cancel":      "dictation.model.remove",
	"dictation.hold":                 "dictation.hold-key --phase <phase>",
	"dictation.hold.pause":           "dictation.hold-key --paused",
	"dictation.hold.resume":          "dictation.hold-key --paused=false",
	"dictation.remove":               "dictation.model.remove",
	"dictation.vocabulary.edit":      "dictation.vocabulary.add <spelling> --replaces <term>",
	"ember.disable":                  "settings.set ember.enabled false",
	"ember.enable":                   "settings.set ember.enabled true",
	"layout.threads-open-as.preview": "settings.set layout.threads_open_as <mode>",
	"notification.act --id":          "notification.act --notification",
	"notification.clear":             "notification.dismiss --all",
	"notification.dismiss --id":      "notification.dismiss <notification>",
	"notification.seen --id":         "notification.seen --notification",
	"notification.get":               "notification.list --notification <notification>",
	"notification.snooze --id":       "notification.snooze <notification>",
	"settings.file":                  "settings.get",
	"settings.schema":                "settings.get",
	"theme.check":                    "theme.list <theme>",
	"theme.duplicate":                "theme.open <theme> --copy",
	"theme.edit":                     "theme.open <theme>",
	"theme.get":                      "theme.list <theme>",
	"theme.pick":                     "theme.open --slot <slot>",
	"theme.reset":                    "settings.reset appearance.theme_<slot>",
	"theme.set-dark":                 "theme.set <theme>",
	"theme.set-light":                "theme.set <theme>",
	"theme.set-scheme":               "settings.set appearance.theme <scheme>",
	"thread.look":                    "notification.post <title> --thread <thread>",
	"ui.notify":                      "notification.post <title> --toast",
	"ui.palette.open":                "palette.open",
	"ui.presence":                    "app.status",
	"update.get":                     "app.status",
	"view.settings":                  "settings.open",
}

// gone are the names from before 1.0.0 that nothing took the place of, and why: "`x` is gone:
// <why>".
var gone = map[string]string{
	// Work: thread, composer, ember, search, memory, usage.
	"ember.reseed": "nothing calls it: Ember starts a new epoch by itself once its context is long or old",
	"theme.ask": "a thread makes a theme itself (the code-foundry skill's reference/making-a-theme.md); the Themes page's " +
		"Ask the model opens a new thread's composer for the user to send (composer.open --no-project --text <what to ask>)",
	"thread.commands":      "the composer lists a thread's slash commands as / is typed, and a thread knows its own",
	"thread.pending":       "thread.list gives what each thread waits for from the user, in its pending",
	"thread.reseed":        "nobody called it: the resident agents' fresh sessions are the daemon's own",
	"thread.snooze.events": "it is the window's own (thread.snooze-options), for its Until menu: thread.snooze takes --repo, --number and --until, or --plugin",
	"view.thread-diff":     "it is the window's own: ⌘⇧D goes between a thread and its diff (thread.diff)",
	"view.thread-info":     "it is the window's own: ⌘⇧I shows or hides the thread's info card (thread.info)",

	// Code: project, workspace, worktree, git, file, diff, action, terminal.
	// Projects (project, workspace, worktree, git).
	"project.worktree.cleanup --path": "worktree.cleanup takes every merged worktree of a project; one goes with worktree.delete <worktree>",
	"project.worktree.new --fetch":    "worktree.new always fetches first",

	// Files (file, diff, action, terminal): reads whose names of now no command has.
	"action.last":       "it was only an offer in the window, which works it out itself: action.runs --thread <thread> has the runs",
	"companion.detach":  "a plugin's own shell keeps its key until it is closed, and nothing has to let go of it",
	"file.match.text":   "the read file.search has the lines of some checkouts' files that contain a text",
	"git.changes":       "the read diff.get with base HEAD has a checkout's uncommitted files, and its etag says when they change: follow it with select etag",
	"git.compare":       "the read diff.get has what differs, in a checkout or a pull request; a side is working, staged, merge-base, empty or a ref",
	"git.file":          "the read diff.file has one side of a file, in a checkout or a pull request",
	"pr.diff":           "the read diff.get with repo and number has a pull request's files and patch",
	"pr.file":           "the read diff.file with repo, number and side (its head commit) has a file of a pull request",
	"thread.attachment": "the read file.read has an attachment, by its path",

	// GitHub: pr.
	"pr.task --pick": "the app no longer asks where a pull request's task goes: pr.task <repo> <number> <kind> sends it to --thread <thread>, " +
		"starts a thread with --new, or goes where pr.get's work says",

	// Artifacts and plugins: artifact, page, plugin, skill, mcp.
	"plugin.installs": "only the app's window showed the installs that run, and it has them already",
	"plugin.reload":   "the app watches the plugins folder, and plugin.restart reads one plugin's manifest again",
	"skill.remove":    "Code Foundry did not install the skill, so its folder is yours to delete: ask an agent to, or delete it yourself",

	// Window: space, pane, tab, layout, help, url.
	"tab.closes-with-thread": "it is a switch in the app, in the menu of a linked tab",
	"tab.keep":               "it is only for the app; a tab that a thread opens or moves is kept",

	// App: settings, theme, dictation, notification, app, daemon, command.
	"data.read": "every read is a command of its own, which prints it with --json and some of its fields with --select: " +
		"`code-foundry pr get <repo> <number> --json --select commit.sha`; `code-foundry command list --kind read` lists them",
	"data.watch": "every read that changes is a command of its own with --watch, a line of JSON now and on each change: " +
		"`code-foundry worktree list --project <project> --watch --select items.branch`; `code-foundry command list --kind read` marks them W",
	"dictation.start":    "a script that starts dictation never gets the words; the app's own window dictates",
	"dictation.stop":     "a script that starts dictation never gets the words; the app's own window dictates",
	"notifications.test": "the Play button beside the alert volume in Settings plays the sound in the app",
}

// Renamed is the call that name, a command from before 1.0.0, is now ("pane.focus.left" ->
// "pane.focus left"); false for any other.
func Renamed(name string) (call string, ok bool) {
	call, ok = renamed[name]
	return call, ok
}

// OldNames are the names that WhyGone knows of, sorted: commands, and arguments of commands
// ("thread.send --id").
func OldNames() []string {
	return slices.Sorted(func(yield func(string) bool) {
		for _, table := range []map[string]string{renamed, gone} {
			for name := range table {
				if !yield(name) {
					return
				}
			}
		}
	})
}

// WhyGone says what became of name, a command from before 1.0.0 or an argument of one
// ("thread.send --id"): "`pane.focus.left` is now `pane.focus left`". "" for a name that it does
// not know.
func WhyGone(name string) string {
	if call, ok := renamed[name]; ok {
		return fmt.Sprintf("`%s` is now `%s`", name, call)
	}
	if why, ok := gone[name]; ok {
		return fmt.Sprintf("`%s` is gone: %s", name, why)
	}
	return ""
}

// RenamedError is Invoke's failure for a name from before 1.0.0. It says the call to make
// instead, and matches ErrUnknownCommand: trying the old one again does not help.
type RenamedError struct {
	Name, Why string
}

func (e *RenamedError) Error() string { return e.Why }

func (e *RenamedError) Unwrap() error { return ErrUnknownCommand }

// renamedArg is the failure of a call that gives an argument by its name from before 1.0.0, nil
// for one that does not.
func renamedArg(name string, specs []ArgSpec, raw map[string]string) error {
	for _, arg := range slices.Sorted(maps.Keys(raw)) {
		if slices.ContainsFunc(specs, func(s ArgSpec) bool { return s.Name == arg }) {
			continue
		}
		if why := WhyGone(name + " --" + arg); why != "" {
			return InvalidArg(arg, "%s", why)
		}
	}
	return nil
}
