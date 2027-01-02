package command

import (
	"errors"
	"testing"
)

func TestAvailability(t *testing.T) {
	r := NewRegistry()
	mustRegister(t, r, valid(func(c *Command) {
		c.Args = []ArgSpec{{Name: "project", Type: String, Required: true, Context: ContextProject, Pick: PickProject}}
		c.When = func(c Context) bool { return c.ActiveProjectID == "web" || c.ActiveProjectID == "quiet" }
		c.WhyUnavailable = func(c Context) string {
			if c.ActiveProjectID == "api" {
				return "On GitHub already"
			}
			return ""
		}
	}))
	mustRegister(t, r, valid(func(c *Command) { c.Name, c.Internal = "test.own", ForWindow }))

	got, err := r.Availability("test.thing", []Context{{ActiveProjectID: "web"}, {ActiveProjectID: "api"}, {ActiveProjectID: "other"}})
	if err != nil {
		t.Fatal(err)
	}
	want := []Availability{{Available: true}, {Reason: "On GitHub already"}, {}}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("availability %d = %+v, want %+v", i, got[i], want[i])
		}
	}

	if _, err := r.Availability("test.none", []Context{{}}); !errors.Is(err, ErrUnknownCommand) {
		t.Errorf("an unknown command: err = %v, want ErrUnknownCommand", err)
	}
	// What only the window may run is unknown to anybody else, as List leaves it out for them.
	if _, err := r.Availability("test.own", []Context{{}}); !errors.Is(err, ErrUnknownCommand) {
		t.Errorf("the window's own, asked by another: err = %v, want ErrUnknownCommand", err)
	}
	if got, err := r.Availability("test.own", []Context{{Window: true, ActiveView: "projects"}}); err != nil || !got[0].Available {
		t.Errorf("the window's own, asked by the window = %+v, %v; want available", got, err)
	}
}

func mustRegister(t *testing.T, r *Registry, c Command) {
	t.Helper()
	if err := r.Register(c); err != nil {
		t.Fatal(err)
	}
}
