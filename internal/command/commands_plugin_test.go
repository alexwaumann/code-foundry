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
		{Name: "hello", DisplayName: "Hello", Version: "0.1.0", State: v1.PluginState_PLUGIN_STATE_DISABLED, NeedsConsent: true,
			ConsentText: "Enable Hello 0.1.0? It comes from the folder /src/hello. It can read your files and runs programs as you (bin/hello).", DevPath: "/src/hello",
			Consent:  helloConsent(),
			Commands: []*v1.PluginCommand{{Name: "plugin.hello.greet", Title: "Greet"}},
			Skills:   []*v1.PluginSkill{{Name: "hello", Description: "Greet.", Enabled: true}}},
		{Name: "quiet", Version: "1.0.0", State: v1.PluginState_PLUGIN_STATE_DISABLED,
			UpdateAvailable: true, UpdateVersion: "1.1.0",
			Surfaces: []*v1.PluginSurface{{Id: "runs", Available: true}, {Id: "checks", Unknown: true}, {Id: "logs"}}},
	}}
	reg := newRegistry()
	if err := errors.Join(command.RegisterPlugin(reg, b), command.RegisterPluginRegistry(reg, &commandtest.PluginRegistry{}, b, nil),
		command.RegisterSkill(reg, command.SkillDeps{Plugins: b})); err != nil {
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
		want      any
	}{
		{name: "list", cmd: "plugin.list", wantMsg: "hello  0.1.0    disabled  1         -                                   -      new: code-foundry plugin enable hello"},
		{name: "list offers updates", cmd: "plugin.list", wantMsg: "1.1.0 available: code-foundry plugin update quiet"},
		{name: "list says unknown for a clause not known yet", cmd: "plugin.list", wantMsg: "runs(on) checks(unknown) logs(off)"},
		{name: "enable asks for consent", cmd: "plugin.enable", args: map[string]string{"plugin": "hello"},
			wantErr: "Enable Hello 0.1.0? It comes from the folder /src/hello. It can read your files and runs programs as you (bin/hello)."},
		{name: "enable with consent", cmd: "plugin.enable", args: map[string]string{"plugin": "hello"}, confirmed: true,
			wantMsg: "enabled hello 0.1.0 (running)\ncommands: code-foundry plugin hello greet", want: commandtest.EnablePlugin{Name: "hello", Consent: true}},
		{name: "enable without needed consent", cmd: "plugin.enable", args: map[string]string{"plugin": "quiet"},
			wantMsg: "enabled quiet 1.0.0 (running)", want: commandtest.EnablePlugin{Name: "quiet", Consent: true}},
		{name: "enable unknown runs and fails", cmd: "plugin.enable", args: map[string]string{"plugin": "nope"}, wantErr: "not_found"},
		{name: "disable", cmd: "plugin.enable", args: map[string]string{"plugin": "hello", "enabled": "false"}, wantMsg: "disabled hello", want: commandtest.DisablePlugin{Name: "hello"}},
		{name: "restart", cmd: "plugin.restart", args: map[string]string{"plugin": "hello"}, wantMsg: "restarted hello (running)"},
		{name: "logs", cmd: "plugin.logs", args: map[string]string{"plugin": "hello"}, wantMsg: "stderr     boom\nlog file: /logs/hello.log"},
		{name: "logs follow prints nothing", cmd: "plugin.logs", args: map[string]string{"plugin": "hello", "follow": "true"}},
		{name: "logs refuse no lines", cmd: "plugin.logs", args: map[string]string{"plugin": "hello", "limit": "0"}, wantErr: "limit is 1 to 1000, not 0"},
		{name: "logs follow from before refused", cmd: "plugin.logs", args: map[string]string{"plugin": "hello", "follow": "true", "before": "5"}, wantErr: "without --before or --after"},
		{name: "logs follow from after refused", cmd: "plugin.logs", args: map[string]string{"plugin": "hello", "follow": "true", "after": "5"}, wantErr: "without --before or --after"},
		{name: "link and enable asks", cmd: "plugin.install", args: map[string]string{"ref": "/src/hello", "enable": "true"}, wantErr: "Enable Hello 0.1.0?"},
		{name: "link and enable", cmd: "plugin.install", args: map[string]string{"ref": "/src/hello", "enable": "true"}, confirmed: true,
			wantMsg: "linked /src/hello as dev plugin hello; enabled hello", want: command.DevPluginParams{Path: "/src/hello", Consent: true}},
		{name: "link and watch", cmd: "plugin.install", args: map[string]string{"ref": "/src/hello", "watch": "true", "build": "make"}, confirmed: true,
			wantMsg: "linked /src/hello as dev plugin hello", want: command.DevPluginParams{Path: "/src/hello", Consent: true, Watch: new(true), Build: "make"}},
		{name: "secrets list", cmd: "plugin.secrets.list", args: map[string]string{"plugin": "hello"}, wantMsg: "KEY    SET\ntoken  "},
		{name: "secrets delete asks", cmd: "plugin.secrets.delete", args: map[string]string{"plugin": "hello", "key": "token"},
			wantErr: "Delete the secret “token”?\nHello uses it. To use it again you have to enter it again."},
		{name: "secrets delete", cmd: "plugin.secrets.delete", args: map[string]string{"plugin": "hello", "key": "token"}, confirmed: true,
			wantMsg: "deleted secret token of plugin Hello", want: commandtest.DeletePluginSecret{Name: "hello", Key: "token"}},
		{name: "skill off", cmd: "skill.enable", args: map[string]string{"plugin": "hello", "skill": "hello", "enabled": "false"},
			wantMsg: "turned off skill hello of plugin hello", want: commandtest.SetPluginSkill{Name: "hello", Skill: "hello"}},
		{name: "skill on", cmd: "skill.enable", args: map[string]string{"plugin": "hello", "skill": "/hello"},
			wantMsg: "turned on skill /hello of plugin hello", want: commandtest.SetPluginSkill{Name: "hello", Skill: "/hello", Enabled: true}},
		{name: "skill unknown", cmd: "skill.enable", args: map[string]string{"plugin": "hello", "skill": "nope"}, wantErr: "not_found"},
		{name: "skill of a plugin has no kind", cmd: "skill.enable", args: map[string]string{"plugin": "hello", "skill": "hello", "kind": "skill"}, wantErr: "--kind is for one of a marketplace"},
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
					if ce.Text() != tt.wantErr && !strings.HasPrefix(ce.Text(), tt.wantErr) {
						t.Fatalf("confirm %q, want %q", ce.Text(), tt.wantErr)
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
				if !commandtest.Equal(reqs[len(reqs)-1], tt.want) {
					t.Errorf("request %v, want %v", reqs[len(reqs)-1], tt.want)
				}
			}
		})
	}
}

// TestPluginConsentBind: the consent prompt of plugin.enable and of plugin.install of a folder binds the yes
// to the text shown: the confirmation carries its digest, and the confirmed re-invoke
// sends it to the daemon, which refuses if the plugin is another one by then.
func TestPluginConsentBind(t *testing.T) {
	for _, tc := range []struct {
		cmd  string
		args map[string]string
		want func(digest string) any
	}{
		{"plugin.enable", map[string]string{"plugin": "hello"}, func(d string) any {
			return commandtest.EnablePlugin{Name: "hello", Consent: true, ConsentDigest: d}
		}},
		{"plugin.install", map[string]string{"ref": "/src/hello", "enable": "true"}, func(d string) any {
			return command.DevPluginParams{Path: "/src/hello", Consent: true, ConsentDigest: d}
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
			if !commandtest.Equal(reqs[len(reqs)-1], tc.want(d)) {
				t.Errorf("request %v, want %v", reqs[len(reqs)-1], tc.want(d))
			}
		})
	}
}

// helloConsent is the parts of pluginFixture's hello's consent text.
func helloConsent() *v1.PluginConsent {
	return &v1.PluginConsent{Name: "Hello", Version: "0.1.0", Source: "the folder /src/hello", Program: []string{"bin/hello"}}
}

// TestPluginConsentParts: the consent's confirmation carries its parts for the window when they
// word the message asked, and none when they do not, so that the window shows the words whole.
func TestPluginConsentParts(t *testing.T) {
	for _, tc := range []struct {
		name string
		cmd  string
		args map[string]string
		uctx command.Context
		want *v1.PluginConsent
	}{
		{name: "enable", cmd: "plugin.enable", args: map[string]string{"plugin": "hello"}, want: helloConsent()},
		{name: "install of a folder", cmd: "plugin.install", args: map[string]string{"ref": "/src/hello", "enable": "true"}, want: helloConsent()},
		// Its message is the call as it will run, around the consent.
		{name: "a caller that does not say who it is", cmd: "plugin.enable", args: map[string]string{"plugin": "hello"},
			uctx: command.Context{Origin: command.OriginUnknown}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reg, _ := pluginFixture(t)
			_, err := reg.Invoke(context.Background(), tc.uctx, tc.cmd, tc.args)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) {
				t.Fatalf("err = %v, want a confirmation", err)
			}
			if !proto.Equal(ce.Consent, tc.want) {
				t.Errorf("consent = %v, want %v (message %q)", ce.Consent, tc.want, ce.Message)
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
		{"the default home", "/Users/me/.code-foundry/plugins", "no plugins (put one in ~/.code-foundry/plugins/<name>, or: code-foundry plugin install <folder>)"},
		{"another home", "/Users/me/scratch/cf/plugins/", "no plugins (put one in ~/scratch/cf/plugins/<name>, or: code-foundry plugin install <folder>)"},
		{"outside the home directory", "/tmp/cf-home/plugins", "no plugins (put one in /tmp/cf-home/plugins/<name>, or: code-foundry plugin install <folder>)"},
		{"not said", "", "no plugins (put one in the plugins folder, or: code-foundry plugin install <folder>)"},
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
		want    any
	}{
		{cmd: "plugin.enable", args: map[string]string{"plugin": "hello", "enabled": "false"}, wantMsg: "disabled hello", want: commandtest.DisablePlugin{Name: "hello"}},
		{cmd: "plugin.enable", args: map[string]string{"plugin": "quiet"}, wantMsg: "enabled quiet 1.0.0 (running)", want: commandtest.EnablePlugin{Name: "quiet", Consent: true}},
		{cmd: "plugin.install", args: map[string]string{"ref": "/src/hello", "enable": "true"}, wantMsg: "linked /src/hello as dev plugin hello", want: command.DevPluginParams{Path: "/src/hello", Consent: true}},
	} {
		t.Run(tt.cmd+" "+tt.args["enabled"], func(t *testing.T) {
			reg, b := pluginFixture(t)
			commandtest.WithData(reg).AnswerFunc("plugin.list", func(json.RawMessage) (any, error) {
				return nil, errors.New("the daemon is shutting down")
			})
			res, err := reg.Invoke(context.Background(), command.Context{}, tt.cmd, tt.args, command.Confirmed(true))
			if err != nil {
				t.Fatalf("err = %v, want the change's result", err)
			}
			if reqs := b.Requests(); !commandtest.Equal(reqs[len(reqs)-1], tt.want) {
				t.Errorf("request %v, want %v", reqs[len(reqs)-1], tt.want)
			}
			if !strings.Contains(res.Message, tt.wantMsg) || res.JSON != nil ||
				len(res.Warnings) != 1 || !strings.Contains(res.Warnings[0], "plugin.list") || !strings.Contains(res.Warnings[0], "shutting down") {
				t.Errorf("message %q, json %v, warnings %q", res.Message, res.JSON, res.Warnings)
			}
		})
	}
}
