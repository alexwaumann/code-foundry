package command_test

import (
	"cmp"
	"context"
	"errors"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace"
)

const pulseConsent = "Enable Pulse 1.2.0? It comes from the registry code-foundry. It can read your files and runs programs as you (./bin/pulse)."

// skills is a skill store with one marketplace skill and one Claude Code plugin, that counts
// its installs. Like the store before its start-up read, it has nothing until it is loaded.
// What a test does not call is left out.
type skills struct {
	command.SkillBackend
	loaded   bool
	installs int
	// asked is what the last UpdateAsked was held to.
	asked map[string]string
	// setupDir is where pdf's setup runs, by is who pdf is by ("" for the fixture's).
	setupDir, by string
}

func (s *skills) EnsureLoaded(context.Context) { s.loaded = true }

func (s *skills) EntryRef(name string, _ marketplace.Kind) (marketplace.Entry, error) {
	if !s.loaded {
		return marketplace.Entry{}, skill.ErrNotFound
	}
	switch name {
	case "pdf":
		return marketplace.Entry{Kind: marketplace.KindSkill, Tier: marketplace.TierCommunity, Name: "pdf", By: cmp.Or(s.by, "Ann"), Registry: "skills", SetupScript: "pdf/install.sh", Path: "pdf"}, nil
	case "lint", "lint@tools":
		return marketplace.Entry{Kind: marketplace.KindPlugin, Tier: marketplace.TierEnterprise, Name: "lint", Registry: "tools"}, nil
	}
	return marketplace.Entry{}, skill.ErrNotFound
}

func (s *skills) Install(context.Context, string, marketplace.Kind) (skill.Change, error) {
	s.installs++
	return skill.Change{}, nil
}

// installed are what is installed: lint and pdf with an update on offer, sheet off.
var installed = []skill.Installed{
	{Kind: marketplace.KindPlugin, Name: "lint", Registry: "tools", Tier: marketplace.TierEnterprise, Version: "1.0.0", Enabled: true, Update: &skill.Offer{Version: "1.1.0"}},
	{Kind: marketplace.KindSkill, Name: "pdf", Registry: "skills", Tier: marketplace.TierCommunity, By: "Ann", Version: "20260101", Enabled: true,
		SetupScript: "install.sh", Dir: "/cf-test/skills/pdf", Update: &skill.Offer{Version: "20260301"}},
	{Kind: marketplace.KindSkill, Name: "sheet", Registry: "skills", Version: "20260101"},
	{Kind: marketplace.KindSkill, Name: "mine", Local: true},
}

func (s *skills) Snapshot() *skill.Snapshot {
	if !s.loaded {
		return &skill.Snapshot{}
	}
	return &skill.Snapshot{Installed: installed}
}

func (s *skills) Updates(kind marketplace.Kind) []skill.Installed {
	var out []skill.Installed
	for _, in := range s.Snapshot().Installed {
		if in.Update != nil && (kind == "" || in.Kind == kind) {
			out = append(out, in)
		}
	}
	return out
}

func (s *skills) Update(context.Context, string, marketplace.Kind) ([]skill.Change, error) {
	s.installs++
	return nil, nil
}

func (s *skills) UpdateAsked(_ context.Context, _ string, _ marketplace.Kind, asked map[string]string) ([]skill.Change, error) {
	s.installs++
	s.asked = asked
	return nil, nil
}

func (s *skills) Enable(context.Context, string, marketplace.Kind) (skill.Change, error) {
	s.installs++
	return skill.Change{}, nil
}

func (s *skills) Disable(context.Context, string, marketplace.Kind) (skill.Change, error) {
	s.installs++
	return skill.Change{}, nil
}

func (s *skills) Setup(_ context.Context, name string) (skill.SetupPlan, error) {
	if name != "pdf" {
		return skill.SetupPlan{}, skill.ErrNoSetup
	}
	return skill.SetupPlan{Name: "pdf", Dir: cmp.Or(s.setupDir, "/cf-test/skills/pdf"), Script: "install.sh", Argv: []string{"/bin/sh", "install.sh"}}, nil
}

type installFixture struct {
	reg    *command.Registry
	queue  *userQueue
	plug   *commandtest.Plugin
	pkgs   *commandtest.PluginRegistry
	skills *skills
	term   *commandtest.Terminal
}

func newInstallFixture(t *testing.T) installFixture {
	t.Helper()
	f := installFixture{reg: newRegistry(), queue: &userQueue{}, skills: &skills{}, term: &commandtest.Terminal{},
		plug: &commandtest.Plugin{Plugins: []*v1.Plugin{
			{Name: "pulse", DisplayName: "Pulse", Version: "1.2.0", NeedsConsent: true, ConsentText: pulseConsent},
			{Name: "notes", DisplayName: "Notes", Version: "0.3.0", Enabled: true},
			{Name: "board", DisplayName: "Board", Version: "2.0.0"},
			{Name: "mine", Dev: true, DevPath: "/Users/x/mine", NeedsConsent: true, ConsentText: "Enable mine 0.1.0? It can read your files and runs programs as you (./mine)."},
			{Name: "clock", Dev: true, DevPath: "/Users/x/clock", Enabled: true, DevBuild: &v1.PluginDevBuild{Command: "make build"}},
			{Name: "radar", Dev: true, DevPath: "/Users/x/radar", Enabled: true, DevWatch: true, DevBuild: &v1.PluginDevBuild{Command: "make build"}},
			{Name: "tide", Dev: true, DevPath: "/Users/x/tide", DevBuild: &v1.PluginDevBuild{Command: "make build"}},
			{Name: "kite", Dev: true, DevPath: "/Users/x/kite", DevWatch: true, DevBuild: &v1.PluginDevBuild{Command: "npm run build"}},
		}},
		pkgs: &commandtest.PluginRegistry{BrowseRes: &v1.BrowsePluginsResponse{Entries: []*v1.PluginIndexEntry{
			{Name: "pulse", DisplayName: "Pulse", Version: "v1.2.0", Registry: "code-foundry"},
			{Name: "diff", DisplayName: "Diff", Version: "1.0.0", Registry: "code-foundry", Bundled: true},
		}}, UpdateRes: []command.PluginUpdate{
			{Name: "notes", CurrentVersion: "0.3.0", Version: "0.4.0", Registry: "code-foundry"},
			{Name: "board", CurrentVersion: "2.0.0", Version: "2.1.0", Registry: "code-foundry"},
			{Name: "radar", CurrentVersion: "1.0.0", Version: "2.0.0", Registry: "elsewhere", InstalledFrom: "code-foundry"},
		}},
	}
	if err := errors.Join(
		command.RegisterPlugin(f.reg, f.plug),
		command.RegisterPluginRegistry(f.reg, f.pkgs, f.plug, nil),
		command.RegisterSkill(f.reg, command.SkillDeps{Skills: f.skills, Terminal: f.term, Project: &commandtest.Project{Projects: actionProjects},
			Thread: &commandtest.Thread{Current: &v1.Thread{ProjectId: "r1", WorktreePath: actFeat}}}),
	); err != nil {
		t.Fatal(err)
	}
	f.reg.SetUserQueue(f.queue)
	return f
}

// What a sandboxed thread's install, enable or link of a plugin or skill asks (turning one off
// asks nothing): what it is,
// where it comes from and what it can do, and the call that a yes makes, pinned to what was
// shown. Nothing is installed or enabled before the yes.
func TestPluginsAsk(t *testing.T) {
	for _, tt := range []struct {
		name, command string
		args          map[string]string
		want          *request.Ask // nil: it runs
	}{
		{"install from a registry", "plugin.install", map[string]string{"ref": "pulse"}, &request.Ask{
			Title: "Install the plugin Pulse 1.2.0?", Summary: "Install the plugin pulse@v1.2.0", Allow: "Install",
			Note: "It comes from the registry code-foundry. It can read your files and run programs as you. It stays off until it is enabled, which asks again.",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "pulse@v1.2.0", "enable": "false", "force": "false"}},
		}},
		{"install and enable", "plugin.install", map[string]string{"ref": "pulse@v1.1.0", "enable": "true"}, &request.Ask{
			Title: "Install the plugin Pulse 1.1.0?", Summary: "Install the plugin pulse@v1.1.0", Allow: "Install",
			Note: "It comes from the registry code-foundry. It can read your files and run programs as you. It is enabled at once.",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "pulse@v1.1.0", "enable": "true", "force": "false"}},
		}},
		{"a bundled plugin back", "plugin.install", map[string]string{"ref": "diff"}, &request.Ask{
			Title: "Install the plugin Diff 1.0.0?", Summary: "Install the plugin diff", Allow: "Install",
			Note: "It comes with the app. It adds pages that can read your files and use Code Foundry for you. It stays off until it is enabled, which asks again.",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "diff", "enable": "false", "force": "false"}},
		}},
		{"from GitHub, taking a name", "plugin.install", map[string]string{"ref": "ann/pulse@v2.0.0", "force": "true"}, &request.Ask{
			Title: "Install the plugin pulse?", Summary: "Install the plugin ann/pulse@v2.0.0", Allow: "Install",
			Note: "It comes from the GitHub release v2.0.0 of ann/pulse. It can read your files and run programs as you. It stays off until it is enabled, which asks again." +
				" If it takes the name of a plugin from another source, that plugin's secrets, data and threads are deleted.",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "ann/pulse@v2.0.0", "enable": "false", "force": "true"}},
		}},
		{"from GitHub, its latest release", "plugin.install", map[string]string{"ref": "ann/pulse"}, &request.Ask{
			Title: "Install the plugin pulse?", Summary: "Install the plugin ann/pulse", Allow: "Install",
			Note: "It comes from the GitHub releases of ann/pulse. It can read your files and run programs as you. It stays off until it is enabled, which asks again.",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "ann/pulse", "enable": "false", "force": "false"}},
		}},
		{"enable, the first time", "plugin.enable", map[string]string{"plugin": "pulse"}, &request.Ask{
			Title: "Enable the plugin Pulse 1.2.0?", Summary: "Enable the plugin pulse", Allow: "Enable",
			Note: "It comes from the registry code-foundry. It can read your files and runs programs as you (./bin/pulse).",
			Call: &request.Call{Command: "plugin.enable", Args: map[string]string{"plugin": "pulse", "enabled": "true", "consent-digest": command.ConfirmDigest(pulseConsent)}},
		}},
		{"enable again", "plugin.enable", map[string]string{"plugin": "board"}, &request.Ask{
			Title: "Enable the plugin Board 2.0.0?", Summary: "Enable the plugin board", Allow: "Enable",
			Note: "The user enabled it before. It starts again, with the access it had.",
			Call: &request.Call{Command: "plugin.enable", Args: map[string]string{"plugin": "board", "enabled": "true"}},
		}},
		{"enable, when it is on", "plugin.enable", map[string]string{"plugin": "notes"}, nil},
		{"disable", "plugin.enable", map[string]string{"plugin": "notes", "enabled": "false"}, nil},
		{"enable a dev plugin that is watched", "plugin.enable", map[string]string{"plugin": "kite"}, &request.Ask{
			Title: "Enable the plugin kite and run its build outside the sandbox?", Summary: "Enable the plugin kite", Command: "npm run build", Allow: "Enable and build",
			Note: "The user enabled it before. It starts again, with the access it had." +
				" The build runs in /Users/x/kite with your login shell, now and each time a file there changes, and does what the files there say then.",
			Call: &request.Call{Command: "plugin.enable", Args: map[string]string{"plugin": "kite", "enabled": "true"}},
		}},
		{"link a folder only", "plugin.install", map[string]string{"ref": "/Users/x/mine"}, &request.Ask{
			Title: "Install the plugin in /Users/x/mine?", Summary: "Install the plugin /Users/x/mine", Allow: "Install",
			Note: "It is linked from that folder. It can read your files and run programs as you. It stays off until it is enabled, which asks again.",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "/Users/x/mine", "enable": "false", "force": "false"}},
		}},
		{"link a plugin nobody agreed to", "plugin.install", map[string]string{"ref": "/Users/x/mine", "enable": "true"}, &request.Ask{
			Title: "Link and enable the plugin mine?", Summary: "Develop the plugin mine in /Users/x/mine", Allow: "Enable",
			Note: "It can read your files and runs programs as you (./mine).",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "/Users/x/mine", "enable": "true", "force": "false",
				"consent-digest": command.ConfirmDigest("Enable mine 0.1.0? It can read your files and runs programs as you (./mine).")}},
		}},
		{"watch: its build starts to run", "plugin.install", map[string]string{"ref": "/Users/x/clock", "watch": "true"}, &request.Ask{
			Title: "Run the build of the plugin clock outside the sandbox?", Summary: "Develop the plugin clock in /Users/x/clock", Command: "make build",
			Allow: "Run the build", InThread: true, Note: "The build runs in /Users/x/clock with your login shell, now and each time a file there changes, and does what the files there say then.",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "/Users/x/clock", "enable": "true", "force": "false", "watch": "true"}},
		}},
		{"another build", "plugin.install", map[string]string{"ref": "/Users/x/radar", "build": "npm run build"}, &request.Ask{
			Title: "Run the build of the plugin radar outside the sandbox?", Summary: "Develop the plugin radar in /Users/x/radar", Command: "npm run build",
			Allow: "Run the build", InThread: true, Note: "The build runs in /Users/x/radar with your login shell, now and each time a file there changes, and does what the files there say then.",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "/Users/x/radar", "enable": "true", "force": "false", "build": "npm run build"}},
		}},
		{"the same watch again", "plugin.install", map[string]string{"ref": "/Users/x/radar", "watch": "true", "build": " make build "}, nil},
		{"watch off", "plugin.install", map[string]string{"ref": "/Users/x/clock", "enable": "true", "watch": "false"}, nil},
		{"on again, and its build", "plugin.install", map[string]string{"ref": "/Users/x/tide", "watch": "true"}, &request.Ask{
			Title: "Enable the plugin tide and run its build outside the sandbox?", Summary: "Develop the plugin tide in /Users/x/tide", Command: "make build",
			Allow: "Enable and build", Note: "The user enabled it before. It starts again, with the access it had." +
				" The build runs in /Users/x/tide with your login shell, now and each time a file there changes, and does what the files there say then.",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "/Users/x/tide", "enable": "true", "force": "false", "watch": "true"}},
		}},
		{"on again", "plugin.install", map[string]string{"ref": "/Users/x/tide", "enable": "true"}, &request.Ask{
			Title: "Enable the plugin tide?", Summary: "Develop the plugin tide in /Users/x/tide", Allow: "Enable",
			Note: "The user enabled it before. It starts again, with the access it had.",
			Call: &request.Call{Command: "plugin.install", Args: map[string]string{"ref": "/Users/x/tide", "enable": "true", "force": "false"}},
		}},
		{"a skill", "skill.install", map[string]string{"skill": "pdf"}, &request.Ask{
			Title: "Install the skill pdf?", Summary: "Install the skill pdf", Allow: "Install",
			Note: "It comes from the marketplace skills (community), by Ann. Claude Code loads it in every new session, in Code Foundry and outside it." +
				" It has a setup script, which runs outside the sandbox when it is set up.",
			Call: &request.Call{Command: "skill.install", Args: map[string]string{"skill": "pdf", "kind": "skill", "asked-entry": anyValue}},
		}},
		{"a skill's setup script", "skill.setup", map[string]string{"skill": "pdf"}, &request.Ask{
			Title: "Run the setup script of the skill pdf outside the sandbox?", Summary: "Set up the skill pdf", Command: "/bin/sh install.sh", Allow: "Run setup",
			Note: "It runs in /cf-test/skills/pdf, in a terminal of its own. A script that changes before you allow it does not run.",
			Call: &request.Call{Command: "skill.setup", Args: map[string]string{"skill": "pdf", "asked-setup": anyValue}},
		}},
		{"a skill that is off", "skill.enable", map[string]string{"skill": "sheet"}, &request.Ask{
			Title: "Enable the skill sheet?", Summary: "Enable the skill sheet", Allow: "Enable",
			Note: "It comes from the marketplace skills. Claude Code loads it in every new session, in Code Foundry and outside it.",
			Call: &request.Call{Command: "skill.enable", Args: map[string]string{"skill": "sheet", "kind": "skill", "enabled": "true"}},
		}},
		{"a skill that is on", "skill.enable", map[string]string{"skill": "pdf"}, nil},
		{"a skill off", "skill.enable", map[string]string{"skill": "pdf", "enabled": "false"}, nil},
		{"a Claude Code plugin's update", "skill.update", map[string]string{"skill": "lint"}, &request.Ask{
			Title: "Update the Claude Code plugin lint?", Summary: "Update the Claude Code plugin lint", Allow: "Update",
			Note: "It comes from the marketplace tools (enterprise). It goes from 1.0.0 to 1.1.0. Claude Code loads the new version in every new session, in Code Foundry and outside it, and its hooks and MCP servers run programs as you there.",
			Call: &request.Call{Command: "skill.update", Args: map[string]string{"skill": "lint@tools", "kind": "plugin", "asked-offers": `{"lint@tools":"1.1.0"}`}},
		}},
		{"a skill with no update", "skill.update", map[string]string{"skill": "sheet"}, nil},
		{"every update", "skill.update", nil, &request.Ask{
			Title: "Update the plugins and skills that have an update?", Summary: "Update lint 1.1.0, pdf 20260301", Allow: "Update",
			Note: "On offer: lint 1.1.0, pdf 20260301. Claude Code loads the new versions in every new session, in Code Foundry and outside it, and a plugin's hooks and MCP servers run programs as you there." +
				" If another update is on offer by the time you allow it, nothing is updated.",
			Call: &request.Call{Command: "skill.update", Args: map[string]string{"asked-offers": `{"lint@tools":"1.1.0","pdf":"20260301"}`}},
		}},
		{"a plugin's update", "plugin.update", map[string]string{"plugin": "notes"}, &request.Ask{
			Title: "Update the plugin notes?", Summary: "Update the plugin notes", Allow: "Update",
			Note: "From 0.3.0 to 0.4.0, from the registry code-foundry. The new version starts at once, and it can read your files and run programs as you.",
			Call: &request.Call{Command: "plugin.update", Args: map[string]string{"plugin": "notes", "asked-offers": `{"notes":"0.4.0"}`}},
		}},
		{"every plugin's update", "plugin.update", nil, &request.Ask{
			Title: "Update the plugins that are on?", Summary: "Update notes", Allow: "Update",
			Note: "On offer: notes 0.3.0 to 0.4.0, from the registry code-foundry. The new versions start at once, and they can read your files and run programs as you." +
				" If another version is on offer by the time you allow it, nothing is updated.",
			Call: &request.Call{Command: "plugin.update", Args: map[string]string{"asked-offers": `{"notes":"0.4.0"}`}},
		}},
		{"a Claude Code plugin", "skill.install", map[string]string{"skill": "lint"}, &request.Ask{
			Title: "Install the Claude Code plugin lint?", Summary: "Install the Claude Code plugin lint", Allow: "Install",
			Note: "It comes from the marketplace tools (enterprise). Claude Code loads it in every new session, in Code Foundry and outside it, and its hooks and MCP servers run programs as you there.",
			Call: &request.Call{Command: "skill.install", Args: map[string]string{"skill": "lint@tools", "kind": "plugin", "asked-entry": anyValue}},
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newInstallFixture(t)
			args := map[string]string{"reason": "to try it"}
			for k, v := range tt.args {
				args[k] = v
			}
			if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), tt.command, args, command.Confirmed(true)); err != nil {
				t.Fatal(err)
			}
			got := f.queue.take()
			changed := f.changed()
			if tt.want == nil {
				if got != nil || changed == 0 {
					t.Fatalf("asked %+v, %d changes", got, changed)
				}
				return
			}
			if got == nil || changed != 0 {
				t.Fatalf("asked %+v, %d changes", got, changed)
			}
			tt.want.Thread, tt.want.Action, tt.want.Reason, tt.want.Deny = "s-1", tt.command, "To try it.", "Deny"
			if diff := askDiff(*tt.want, *got); diff != "" {
				t.Error(diff)
			}
			// A yes makes the call as it was shown, and it goes through.
			if _, err := f.reg.CarryOut(t.Context(), "s-1", *got.Call); err != nil {
				t.Fatalf("the yes: %v", err)
			}
			if f.changed() == 0 {
				t.Error("the yes changed nothing")
			}
		})
	}
}

// A thread out of the sandbox, and the user, install and enable as before.
func TestPluginsAskOnlyInASandbox(t *testing.T) {
	for _, ctx := range []command.Context{byThread("s-free"), {ActiveThreadID: "s-1", Window: true, ActiveView: "plugins"}} {
		f := newInstallFixture(t)
		if _, err := f.reg.Invoke(t.Context(), ctx, "plugin.enable", map[string]string{"plugin": "board"}); err != nil {
			t.Fatal(err)
		}
		if a := f.queue.take(); a != nil || f.changed() != 1 {
			t.Errorf("%+v: asked %+v, %d changes", ctx, a, f.changed())
		}
	}
}

// The consent to run a plugin's code is the user's to give: a thread out of the sandbox asks it
// too, with the card a sandboxed one gets, whatever it says with its call. Installing without
// enabling, and enabling what the user agreed to before, ask it nothing.
func TestConsentAsksInEveryThread(t *testing.T) {
	for _, tt := range []struct {
		name, command string
		args          map[string]string
		title         string // "" for none
	}{
		{"enabling", "plugin.enable", map[string]string{"plugin": "pulse"}, "Enable the plugin Pulse 1.2.0?"},
		{"installing and enabling", "plugin.install", map[string]string{"ref": "pulse", "enable": "true"}, "Install the plugin Pulse 1.2.0?"},
		{"installing", "plugin.install", map[string]string{"ref": "pulse"}, ""},
		{"enabling again", "plugin.enable", map[string]string{"plugin": "board"}, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newInstallFixture(t)
			if _, err := f.reg.Invoke(t.Context(), byThread("s-free"), tt.command, tt.args, command.Confirmed(true), command.Yes("thread")); err != nil {
				t.Fatal(err)
			}
			a := f.queue.take()
			switch {
			case tt.title == "" && (a != nil || f.changed() != 1):
				t.Errorf("asked %+v, %d changes", a, f.changed())
			case tt.title != "" && (a == nil || a.Title != tt.title || f.changed() != 0):
				t.Errorf("asked %+v, %d changes", a, f.changed())
			}
		})
	}
}

// A request holds what its question bound as it was, sealed only when the yes carries it out:
// a daemon that restarted in between, with a seal of its own, carries it out still, and the
// thread that reads the request cannot hand the values on as its own.
func TestPluginsAskKeptOverARestart(t *testing.T) {
	f := newInstallFixture(t)
	if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), "plugin.enable", map[string]string{"plugin": "pulse", "reason": "to try it"}); err != nil {
		t.Fatal(err)
	}
	a := f.queue.take()
	if a == nil || a.Call == nil || a.Call.Args["consent-digest"] != command.ConfirmDigest(pulseConsent) {
		t.Fatalf("asked %+v", a)
	}
	if _, err := f.reg.Invoke(t.Context(), byThread("s-free"), "plugin.enable", a.Call.Args); err == nil || f.changed() != 0 {
		t.Errorf("a thread handed on the request's values: %v, %d changes", err, f.changed())
	}
	next := newInstallFixture(t)
	if _, err := next.reg.CarryOut(t.Context(), "s-1", *a.Call); err != nil || next.changed() != 1 {
		t.Errorf("the yes after a restart: %v, %d changes", err, next.changed())
	}
}

// A dev plugin whose dry run fails (its folder is gone, or its manifest does not read) may build
// once it is on, and a card could not say what: the call fails, saying why, and asks nothing.
func TestPluginsAskWhenTheBuildCannotBeRead(t *testing.T) {
	f := newInstallFixture(t)
	f.plug.DevErrs = map[string]error{"/Users/x/tide": errors.New("invalid argument: /Users/x/tide: no plugin.json")}
	_, err := f.reg.Invoke(t.Context(), byThread("s-1"), "plugin.enable", map[string]string{"plugin": "tide", "reason": "to try it"})
	if err == nil || !strings.Contains(err.Error(), "what enabling the plugin tide would build cannot be read from /Users/x/tide, so nothing was asked: invalid argument: /Users/x/tide: no plugin.json") {
		t.Fatalf("err = %v", err)
	}
	if a := f.queue.take(); a != nil || f.changed() != 0 {
		t.Errorf("asked %+v, %d changes", a, f.changed())
	}
}

// changed counts the calls that install, enable or link something.
func (f installFixture) changed() int {
	n := f.skills.installs
	for _, c := range f.plug.Requests() {
		switch c := c.(type) {
		case commandtest.EnablePlugin, commandtest.DisablePlugin:
			n++
		case command.DevPluginParams:
			if !c.DryRun {
				n++
			}
		}
	}
	for _, c := range f.pkgs.Requests() {
		switch c := c.(type) {
		case command.InstallPluginParams:
			n++
		case commandtest.UpdatePlugins:
			if !c.Check {
				n++
			}
		case commandtest.UpdateAsked:
			n++
		}
	}
	for _, c := range f.term.Requests() {
		if _, ok := c.(command.CreateTerminalParams); ok {
			n++
		}
	}
	return n
}

// anyValue is a value of a call's argument that askDiff takes as any that is not empty: a digest
// that the test does not work out.
const anyValue = "<any>"

// askDiff says where got differs from want, field by field.
func askDiff(want, got request.Ask) string {
	var out []string
	check := func(name, w, g string) {
		if w != g {
			out = append(out, name+": got "+g+"\n  want "+w)
		}
	}
	check("title", want.Title, got.Title)
	check("summary", want.Summary, got.Summary)
	check("command", want.Command, got.Command)
	check("note", want.Note, got.Note)
	check("allow", want.Allow, got.Allow)
	check("deny", want.Deny, got.Deny)
	check("thread", want.Thread, got.Thread)
	check("action", want.Action, got.Action)
	check("reason", want.Reason, got.Reason)
	if want.InThread != got.InThread {
		out = append(out, "in thread differs")
	}
	if got.Call == nil || want.Call.Command != got.Call.Command || len(want.Call.Args) != len(got.Call.Args) {
		out = append(out, "call: got "+callString(got.Call)+"\n  want "+callString(want.Call))
	} else {
		for k, v := range want.Call.Args {
			if g := got.Call.Args[k]; g != v && (v != anyValue || g == "") {
				out = append(out, "call: got "+callString(got.Call)+"\n  want "+callString(want.Call))
				break
			}
		}
	}
	return strings.Join(out, "\n")
}

func callString(c *request.Call) string {
	if c == nil {
		return "none"
	}
	s := c.Command
	for k, v := range c.Args {
		s += " " + k + "=" + v
	}
	return s
}
