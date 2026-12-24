package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func pluginFixture(t *testing.T) (*command.Registry, *commandtest.Plugin) {
	t.Helper()
	b := &commandtest.Plugin{Plugins: []*v1.Plugin{
		{Name: "hello", Version: "0.1.0", State: v1.PluginState_PLUGIN_STATE_DISABLED, NeedsConsent: true,
			ConsentText: "Enable Hello 0.1.0? It comes from the folder /src/hello. It can read your files and runs programs as you (bin/hello).", DevPath: "/src/hello",
			Commands: []*v1.PluginCommand{{Name: "plugin.hello.greet", Title: "Greet"}},
			Skills:   []*v1.PluginSkill{{Name: "hello", Description: "Greet.", Enabled: true}}},
		{Name: "quiet", Version: "1.0.0", State: v1.PluginState_PLUGIN_STATE_DISABLED,
			UpdateAvailable: true, UpdateVersion: "1.1.0",
			Surfaces: []*v1.PluginSurface{{Id: "runs", Available: true}, {Id: "checks", Unknown: true}, {Id: "logs"}}},
	}}
	reg := newRegistry()
	if err := command.RegisterPlugin(reg, b); err != nil {
		t.Fatal(err)
	}
	return reg, b
}

func TestPluginCommands(t *testing.T) {
	tests := []struct {
		name      string
		cmd       string
		args      map[string]string
		confirmed bool
		wantErr   string // a ConfirmError's message, or a substring of the error
		wantMsg   string // substring
		want      proto.Message
	}{
		{name: "list", cmd: "plugin.list", wantMsg: "hello  0.1.0    disabled  1         -                                   -      new: code-foundry plugin enable hello"},
		{name: "list offers updates", cmd: "plugin.list", wantMsg: "1.1.0 available: code-foundry plugin update quiet"},
		{name: "list says unknown for a clause not known yet", cmd: "plugin.list", wantMsg: "runs(on) checks(unknown) logs(off)"},
		{name: "enable asks for consent", cmd: "plugin.enable", args: map[string]string{"name": "hello"},
			wantErr: "Enable Hello 0.1.0? It comes from the folder /src/hello. It can read your files and runs programs as you (bin/hello)."},
		{name: "enable with consent", cmd: "plugin.enable", args: map[string]string{"name": "hello"}, confirmed: true,
			wantMsg: "enabled hello 0.1.0 (running)\ncommands: code-foundry plugin hello greet", want: &v1.EnablePluginRequest{Name: "hello", Consent: true}},
		{name: "enable without needed consent", cmd: "plugin.enable", args: map[string]string{"name": "quiet"},
			wantMsg: "enabled quiet 1.0.0 (running)", want: &v1.EnablePluginRequest{Name: "quiet", Consent: true}},
		{name: "enable unknown runs and fails", cmd: "plugin.enable", args: map[string]string{"name": "nope"}, wantErr: "not_found"},
		{name: "disable", cmd: "plugin.disable", args: map[string]string{"name": "hello"}, wantMsg: "disabled hello", want: &v1.DisablePluginRequest{Name: "hello"}},
		{name: "restart", cmd: "plugin.restart", args: map[string]string{"name": "hello"}, wantMsg: "restarted hello (running)"},
		{name: "logs", cmd: "plugin.logs", args: map[string]string{"name": "hello"}, wantMsg: "stderr     boom\nlog file: /logs/hello.log"},
		{name: "logs follow prints nothing", cmd: "plugin.logs", args: map[string]string{"name": "hello", "follow": "true"}},
		{name: "logs refuse no lines", cmd: "plugin.logs", args: map[string]string{"name": "hello", "limit": "0"}, wantErr: "limit is 1 to 1000, not 0"},
		{name: "logs follow from before refused", cmd: "plugin.logs", args: map[string]string{"name": "hello", "follow": "true", "before": "5"}, wantErr: "without --before or --after"},
		{name: "logs follow from after refused", cmd: "plugin.logs", args: map[string]string{"name": "hello", "follow": "true", "after": "5"}, wantErr: "without --before or --after"},
		{name: "dev asks", cmd: "plugin.dev", args: map[string]string{"path": "/src/hello"}, wantErr: "Enable Hello 0.1.0?"},
		{name: "dev", cmd: "plugin.dev", args: map[string]string{"path": "/src/hello"}, confirmed: true,
			wantMsg: "linked /src/hello as dev plugin hello; enabled hello", want: &v1.DevPluginRequest{Path: "/src/hello", Consent: true}},
		{name: "secrets list", cmd: "plugin.secrets.list", args: map[string]string{"name": "hello"}, wantMsg: "KEY    SET\ntoken  "},
		{name: "secrets delete asks", cmd: "plugin.secrets.delete", args: map[string]string{"name": "hello", "key": "token"},
			wantErr: "Delete secret token of plugin hello from the Keychain?"},
		{name: "secrets delete", cmd: "plugin.secrets.delete", args: map[string]string{"name": "hello", "key": "token"}, confirmed: true,
			wantMsg: "deleted secret token of plugin hello", want: &v1.DeletePluginSecretRequest{Name: "hello", Key: "token"}},
		{name: "reload", cmd: "plugin.reload", wantMsg: "rescanned"},
		{name: "skill off", cmd: "plugin.skills.disable", args: map[string]string{"name": "hello", "skill": "hello"},
			wantMsg: "turned off skill hello of plugin hello", want: &v1.SetPluginSkillRequest{Name: "hello", Skill: "hello"}},
		{name: "skill on", cmd: "plugin.skills.enable", args: map[string]string{"name": "hello", "skill": "/hello"},
			wantMsg: "turned on skill /hello of plugin hello", want: &v1.SetPluginSkillRequest{Name: "hello", Skill: "/hello", Enabled: true}},
		{name: "skill unknown", cmd: "plugin.skills.enable", args: map[string]string{"name": "hello", "skill": "nope"}, wantErr: "not_found"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b := pluginFixture(t)
			b.Lines = []*v1.PluginLogLine{{Seq: 1, Time: timestamppb.Now(), Source: "stderr", Text: "boom"}}
			commandtest.WithData(reg).Answer("plugin.logs", pageapi.PluginLog{
				Items: []pageapi.PluginLogLine{{Seq: 1, CreatedAt: time.Now(), Source: "stderr", Text: "boom"}}, Path: "/logs/hello.log"})
			b.Secrets = []*v1.PluginSecret{{Key: "token", UpdatedAt: timestamppb.Now()}}
			var opts []command.InvokeOption
			if tt.confirmed {
				opts = append(opts, command.Confirmed(true))
			}
			res, err := reg.Invoke(context.Background(), command.Context{Origin: command.OriginCLI}, tt.cmd, tt.args, opts...)
			if tt.wantErr != "" {
				var ce *command.ConfirmError
				if errors.As(err, &ce) {
					if ce.Message != tt.wantErr && !strings.HasPrefix(ce.Message, tt.wantErr) {
						t.Fatalf("confirm %q, want %q", ce.Message, tt.wantErr)
					}
					return
				}
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(res.Message, tt.wantMsg) {
				t.Errorf("message %q, want %q", res.Message, tt.wantMsg)
			}
			if tt.wantMsg == "" && res.Message != "" {
				t.Errorf("message %q, want none", res.Message)
			}
			if tt.want != nil {
				reqs := b.Requests()
				if !proto.Equal(reqs[len(reqs)-1], tt.want) {
					t.Errorf("request %v, want %v", reqs[len(reqs)-1], tt.want)
				}
			}
		})
	}
}

// TestPluginConsentBind: plugin.enable's and plugin.dev's consent prompt binds the yes
// to the text shown: the confirmation carries its digest, and the confirmed re-invoke
// sends it to the daemon, which refuses if the plugin is another one by then.
func TestPluginConsentBind(t *testing.T) {
	for _, tc := range []struct {
		cmd  string
		args map[string]string
		want func(digest string) proto.Message
	}{
		{"plugin.enable", map[string]string{"name": "hello"}, func(d string) proto.Message {
			return &v1.EnablePluginRequest{Name: "hello", Consent: true, ConsentDigest: d}
		}},
		{"plugin.dev", map[string]string{"path": "/src/hello"}, func(d string) proto.Message {
			return &v1.DevPluginRequest{Path: "/src/hello", Consent: true, ConsentDigest: d}
		}},
	} {
		t.Run(tc.cmd, func(t *testing.T) {
			reg, b := pluginFixture(t)
			_, err := reg.Invoke(context.Background(), command.Context{}, tc.cmd, tc.args)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) {
				t.Fatalf("err = %v, want a confirmation", err)
			}
			d, _, _ := strings.Cut(ce.Bind["consent-digest"], ".") // before its seal
			if len(ce.Bind) != 1 || d != command.ConfirmDigest(ce.Message) || len(ce.Args) != 0 {
				t.Fatalf("bind %v args %v for %q", ce.Bind, ce.Args, ce.Message)
			}
			args := maps.Clone(ce.Bind)
			for k, v := range tc.args {
				args[k] = v
			}
			if _, err := reg.Invoke(context.Background(), command.Context{}, tc.cmd, args, command.Confirmed(true)); err != nil {
				t.Fatal(err)
			}
			reqs := b.Requests()
			if !proto.Equal(reqs[len(reqs)-1], tc.want(d)) {
				t.Errorf("request %v, want %v", reqs[len(reqs)-1], tc.want(d))
			}
		})
	}
}

// TestPluginListNone: with no plugins, plugin.list names the daemon's plugins folder, the
// home directory as "~", wherever CODE_FOUNDRY_HOME puts it.
func TestPluginListNone(t *testing.T) {
	t.Setenv("HOME", "/Users/me")
	tests := []struct {
		name, dir, want string
	}{
		{"the default home", "/Users/me/.code-foundry/plugins", "no plugins (put one in ~/.code-foundry/plugins/<name>, or: code-foundry plugin dev <folder>)"},
		{"another home", "/Users/me/scratch/cf/plugins/", "no plugins (put one in ~/scratch/cf/plugins/<name>, or: code-foundry plugin dev <folder>)"},
		{"outside the home directory", "/tmp/cf-home/plugins", "no plugins (put one in /tmp/cf-home/plugins/<name>, or: code-foundry plugin dev <folder>)"},
		{"not said", "", "no plugins (put one in the plugins folder, or: code-foundry plugin dev <folder>)"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newRegistry()
			if err := command.RegisterPlugin(r, &commandtest.Plugin{PluginsDir: tt.dir}); err != nil {
				t.Fatal(err)
			}
			res, err := r.Invoke(context.Background(), command.Context{}, "plugin.list", nil)
			if err != nil || res.Message != tt.want {
				t.Errorf("plugin.list = %q, %v\nwant %q", res.Message, err, tt.want)
			}
		})
	}
}

func TestPluginListIssues(t *testing.T) {
	r := newRegistry()
	if err := command.RegisterPlugin(r, &commandtest.Plugin{Plugins: []*v1.Plugin{{Name: "counter", Issues: []string{"Unknown icon"}}}}); err != nil {
		t.Fatal(err)
	}
	res, err := r.Invoke(t.Context(), command.Context{}, "plugin.list", nil)
	if err != nil || !strings.Contains(res.Message, "Unknown icon") {
		t.Errorf("plugin list = %s, %v", res.Message, err)
	}
}

// A change to a plugin that is made stands when the read of the plugin after it fails: the
// command succeeds with its message and a warning, so that a caller does not make it again.
func TestPluginChangeStandsWhenItsReadFails(t *testing.T) {
	for _, tt := range []struct {
		cmd     string
		args    map[string]string
		wantMsg string
		want    proto.Message
	}{
		{cmd: "plugin.disable", args: map[string]string{"name": "hello"}, wantMsg: "disabled hello", want: &v1.DisablePluginRequest{Name: "hello"}},
		{cmd: "plugin.enable", args: map[string]string{"name": "quiet"}, wantMsg: "enabled quiet 1.0.0 (running)", want: &v1.EnablePluginRequest{Name: "quiet", Consent: true}},
		{cmd: "plugin.dev", args: map[string]string{"path": "/src/hello"}, wantMsg: "linked /src/hello as dev plugin hello", want: &v1.DevPluginRequest{Path: "/src/hello", Consent: true}},
	} {
		t.Run(tt.cmd, func(t *testing.T) {
			reg, b := pluginFixture(t)
			commandtest.WithData(reg).AnswerFunc("plugin.get", func(json.RawMessage) (any, error) {
				return nil, errors.New("the daemon is shutting down")
			})
			res, err := reg.Invoke(context.Background(), command.Context{}, tt.cmd, tt.args, command.Confirmed(true))
			if err != nil {
				t.Fatalf("err = %v, want the change's result", err)
			}
			if reqs := b.Requests(); !proto.Equal(reqs[len(reqs)-1], tt.want) {
				t.Errorf("request %v, want %v", reqs[len(reqs)-1], tt.want)
			}
			if !strings.Contains(res.Message, tt.wantMsg) || res.JSON != nil ||
				len(res.Warnings) != 1 || !strings.Contains(res.Warnings[0], "plugin.get") || !strings.Contains(res.Warnings[0], "shutting down") {
				t.Errorf("message %q, json %v, warnings %q", res.Message, res.JSON, res.Warnings)
			}
		})
	}
}
