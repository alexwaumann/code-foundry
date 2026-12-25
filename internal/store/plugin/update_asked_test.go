package plugin_test

import (
	"context"
	"errors"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// An update held to what the user was asked about: an enabled plugin's version on offer that the
// question did not name refuses the whole call, and nothing is installed. The version it named
// installs, and so does a disabled plugin's update, which runs nothing until it is enabled.
func TestUpdateAsked(t *testing.T) {
	g := newRegRig(t)
	ctx := context.Background()
	g.publish(g.build("hello", "0.1.0"))
	g.publish(g.build("bye", "1.0.0"))
	m := g.start()
	if _, err := m.Install(ctx, plugin.InstallRequest{Ref: "hello", Enable: true, Consent: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Install(ctx, plugin.InstallRequest{Ref: "bye"}); err != nil {
		t.Fatal(err)
	}
	g.waitState("hello", plugin.StateRunning)
	g.publish(g.build("hello", "0.1.1"))
	g.publish(g.build("bye", "1.1.0"))
	if _, err := m.CheckUpdates(ctx, true); err != nil {
		t.Fatal(err)
	}
	for _, asked := range []map[string]string{nil, {"bye": "1.1.0"}, {"hello": "0.1.0"}} {
		if ups, err := m.UpdateAsked(ctx, "", asked); !errors.Is(err, plugin.ErrFailedPrecondition) || ups != nil {
			t.Errorf("held to %v: %+v, %v", asked, ups, err)
		}
	}
	for _, name := range []string{"hello", "bye"} {
		if p, _ := m.Snapshot().Plugin(name); p.Update == nil || p.Manifest.Version == p.Update.Version {
			t.Fatalf("%s was updated unasked: %+v", name, p.Manifest)
		}
	}
	ups, err := m.UpdateAsked(ctx, "", map[string]string{"hello": "0.1.1"})
	if err != nil || len(ups) != 2 {
		t.Fatalf("as asked: %+v, %v", ups, err)
	}
	for _, u := range ups {
		if !u.Updated || u.Error != "" {
			t.Errorf("%+v", u)
		}
	}
	g.wait("hello", "0.1.1 running", func(p plugin.Plugin) bool {
		return p.Manifest.Version == "0.1.1" && p.State == plugin.StateRunning
	})
}
