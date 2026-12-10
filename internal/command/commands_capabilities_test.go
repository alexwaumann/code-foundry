package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/store/settings/settingstest"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace"
	"github.com/alexwaumann/code-foundry/internal/version"
)

type capFixture struct {
	reg     *command.Registry
	plugins *commandtest.Plugin
	memory  *commandtest.Memory
	skills  *commandtest.SkillSnapshot
	schema  *v1.GetSettingsSchemaResponse
}

// newCapFixture registers daemon.capabilities next to the commands its groups read
// (daemon, view, MCP and agents panels, settings, memory, presence) over fakes: a
// thread s-1 is viewed in one of two attended windows, one plugin with a command and a
// surface, two memory entries, one marketplace skill.
func newCapFixture(t *testing.T) capFixture {
	t.Helper()
	ctx := context.Background()
	st, err := settingstest.New(ctx, t.TempDir(), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	set := api.NewSettings(st)
	schema, err := set.GetSchema(ctx, connect.NewRequest(&v1.GetSettingsSchemaRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	f := capFixture{
		reg: command.NewRegistry(),
		plugins: &commandtest.Plugin{Plugins: []*v1.Plugin{{
			Name: "gh-actions", Version: "0.3.0", Enabled: true, State: v1.PluginState_PLUGIN_STATE_RUNNING,
			Description: "GitHub Actions runs for the thread's branch. Rerun failed jobs.",
			Commands:    []*v1.PluginCommand{{Name: "plugin.gh-actions.rerun", Title: "Rerun Failed Jobs"}},
			Surfaces: []*v1.PluginSurface{{Id: "runs", Title: "Actions", Scope: "thread",
				ShowCommand: "plugin.gh-actions.show.runs", Kind: "plugin.gh-actions.runs"}},
		}}},
		memory: &commandtest.Memory{Texts: []string{"Always open PRs as drafts", "Never open the side panel on your own"}},
		skills: &commandtest.SkillSnapshot{Snap: &skill.Snapshot{Installed: []skill.Installed{
			{Kind: marketplace.KindSkill, Name: "sql-helper", Registry: "ai-marketplace", Enabled: true, Description: "Write SQL: queries and migrations."},
			{Kind: marketplace.KindSkill, Name: "gone", Missing: true},
		}}},
		schema: schema.Msg,
	}
	thread := &commandtest.Thread{}
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	pres := command.PresenceDeps{
		Presence: func() presence.State { return presence.State{Kind: presence.Foreground, Attended: true} },
		Windows:  func() int { return 2 },
		Viewed:   func(id string) bool { return id == "s-1" },
	}
	v := version.Info{Version: "v0.21.3", Commit: "844a109c01234567890abcdef0123456789abcde", GoVersion: "go1.26.10"}
	err = errors.Join(
		command.RegisterDaemon(f.reg, command.DaemonInfo{Version: v}),
		command.RegisterView(f.reg, command.ViewDeps{Emitter: emit, Thread: thread}),
		command.RegisterMcp(f.reg, thread, emit),
		command.RegisterAgents(f.reg, thread, emit),
		command.RegisterSettings(f.reg, set, nil),
		command.RegisterMemory(f.reg, command.MemoryDeps{}),
		command.RegisterPresence(f.reg, pres),
		command.RegisterCapabilities(f.reg, command.CapabilitiesDeps{
			Version: v, Settings: set, Memory: f.memory, Plugins: f.plugins, Skills: f.skills, Presence: pres,
			Shipped: func() []command.ShippedSkill {
				return []command.ShippedSkill{
					{Name: "code-foundry", Purpose: "Start here for anything about Code Foundry", Path: "/h/claude/.claude/skills/code-foundry/SKILL.md"},
					{Name: "code-foundry-help", Purpose: "Answer how-to questions", Path: "/h/claude/.claude/skills/code-foundry-help/SKILL.md"},
				}
			},
		}),
	)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func (f capFixture) run(t *testing.T, args map[string]string) (command.Result, error) {
	t.Helper()
	return f.reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s-1"}, "daemon.capabilities", args)
}

// A group that cannot be read says why on its index line; the others still list.
func TestCapabilitiesIndexError(t *testing.T) {
	f := newCapFixture(t)
	f.memory.Err = errors.New("permission denied")
	f.plugins.Err = connect.NewError(connect.CodeUnavailable, errors.New("plugins down"))
	res, err := f.run(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"memory           remembered standing preferences (memory.* verbs) (unavailable: read the memory: permission denied)",
		"plugins          installed plugins with their commands and surfaces (unavailable: list plugins: ", "\nsettings  "} {
		if !strings.Contains(res.Message, want) {
			t.Errorf("index lacks %q:\n%s", want, res.Message)
		}
	}
	if _, err := f.run(t, map[string]string{"group": "memory"}); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Errorf("--group memory err = %v", err)
	}
	// A daemon without the plugin store lists no plugins rather than failing.
	f.plugins.Err = connect.NewError(connect.CodeUnimplemented, nil)
	if res, err := f.run(t, map[string]string{"group": "plugins"}); err != nil || !strings.HasPrefix(res.Message, "plugins: 0 installed.") {
		t.Errorf("--group plugins without a store = %q, %v", res.Message, err)
	}
}

// A dev build's build group says its source may not match.
func TestCapabilitiesDevBuild(t *testing.T) {
	reg := command.NewRegistry()
	if err := command.RegisterCapabilities(reg, command.CapabilitiesDeps{Version: version.Info{Version: "dev", Commit: "0123456789abcdef0123456789abcdef01234567-dirty"}}); err != nil {
		t.Fatal(err)
	}
	res, err := reg.Invoke(context.Background(), command.Context{}, "daemon.capabilities", map[string]string{"group": "build"})
	if err != nil || !strings.Contains(res.Message, "(dev build: the source there may not match this build)") {
		t.Errorf("dev build = %q, %v", res.Message, err)
	}
	// Without stores every group still answers: empty, not failing.
	res, err = reg.Invoke(context.Background(), command.Context{}, "daemon.capabilities", nil)
	if err != nil || !strings.Contains(res.Message, "settings") || !strings.Contains(res.Message, "(unavailable: no settings)") {
		t.Errorf("bare index = %q, %v", res.Message, err)
	}
	for _, g := range []string{"skills", "plugins", "memory", "presence", "pages", "panel"} {
		if _, err := reg.Invoke(context.Background(), command.Context{}, "daemon.capabilities", map[string]string{"group": g}); err != nil {
			t.Errorf("--group %s without stores: %v", g, err)
		}
	}
}
