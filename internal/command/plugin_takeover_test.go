package command_test

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// errTaken is the refusal as internal/api gives it.
var errTaken = connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("failed precondition: %w",
	&command.TakeoverError{Name: "hello", From: "the folder /a", To: "the registry r", Inherits: "the consent you gave it and its 1 secret(s) in the Keychain"}))

// takenRegistry and takenDev refuse the name hello without force, as the store does.
type takenRegistry struct{ *commandtest.PluginRegistry }

func (b takenRegistry) Install(ctx context.Context, p command.InstallPluginParams) (*command.InstallPluginResult, error) {
	res, err := b.PluginRegistry.Install(ctx, p)
	if !p.Force {
		return nil, errTaken
	}
	return res, err
}

type takenDev struct{ *commandtest.Plugin }

func (b takenDev) Dev(ctx context.Context, p command.DevPluginParams) (*command.DevPluginResult, error) {
	res, err := b.Plugin.Dev(ctx, p)
	if !p.Force {
		return nil, errTaken
	}
	return res, err
}

// A name another source's plugin left its data behind under is a question, confirmed or not: what
// would be deleted, answered by --force. plugin.install of a folder that it enables asks the
// consent, and the yes is bound to it.
func TestPluginTakeoverAsks(t *testing.T) {
	const consent = "Enable Hello 0.1.0?\nIt replaces the plugin hello from the folder /a: it deletes the consent you gave it."
	for _, tt := range []struct {
		cmd     string
		args    map[string]string
		message string
		bind    map[string]string
		want    any
	}{
		{"plugin.install", map[string]string{"ref": "hello"},
			"Replace hello?\nThe one you have came from the folder /a. The new one is from the registry r.\n\n" +
				"This deletes what the one you have keeps: the consent you gave it and its 1 secret(s) in the Keychain. This cannot be undone.",
			nil, command.InstallPluginParams{Ref: "hello", Force: true}},
		{"plugin.install", map[string]string{"ref": "/src/hello", "enable": "true"}, consent, map[string]string{"consent-digest": command.ConfirmDigest(consent)},
			command.DevPluginParams{Path: "/src/hello", Consent: true, Force: true, ConsentDigest: command.ConfirmDigest(consent)}},
	} {
		for _, confirmed := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s confirmed=%v", tt.args["ref"], confirmed), func(t *testing.T) {
				reg := newRegistry()
				installs := &commandtest.PluginRegistry{}
				dev := &commandtest.Plugin{Plugins: []*v1.Plugin{{Name: "hello", DevPath: "/src/hello", NeedsConsent: true, ConsentText: consent}}}
				if err := errors.Join(command.RegisterPluginRegistry(reg, takenRegistry{installs}, takenDev{dev}, &commandtest.Thread{}), command.RegisterPlugin(reg, takenDev{dev})); err != nil {
					t.Fatal(err)
				}
				_, err := reg.Invoke(t.Context(), command.Context{}, tt.cmd, tt.args, command.Confirmed(confirmed))
				var ask *command.ConfirmError
				if !errors.As(err, &ask) || ask.Title != "Replace Plugin" || ask.Text() != tt.message ||
					!maps.Equal(ask.Args, map[string]string{"force": "true"}) || !maps.EqualFunc(ask.Bind, tt.bind, func(sealed, v string) bool { return strings.HasPrefix(sealed, v+".") }) {
					t.Fatalf("asked %+v (%v)", ask, err)
				}
				args := maps.Clone(tt.args)
				maps.Copy(args, ask.Args)
				maps.Copy(args, ask.Bind)
				if _, err := reg.Invoke(t.Context(), command.Context{}, tt.cmd, args, command.Confirmed(true)); err != nil {
					t.Fatal(err)
				}
				reqs := append(installs.Requests(), dev.Requests()...)
				if last := reqs[len(reqs)-1]; !commandtest.Equal(last, tt.want) {
					t.Errorf("after the yes: %v, want %v", last, tt.want)
				}
			})
		}
	}
}
