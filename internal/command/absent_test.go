package command

import (
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// absences knows of every name that starts with "plugin.off.".
type absences struct{}

func (absences) WhyAbsent(name string) string {
	if strings.HasPrefix(name, "plugin.off.") {
		return "Off is disabled: enable it in Settings → Plugins"
	}
	return ""
}

// Invoke and command.list by name ask the registry's Absences only about a name that is not
// registered, and answer what they know as unavailable, in their words.
func TestInvokeAbsent(t *testing.T) {
	r := NewRegistry()
	if err := r.Register(valid(func(c *Command) { c.Name = "plugin.off.registered" })); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, run, says string
		set             bool
		unknown         bool
	}{
		{name: "no absences", run: "plugin.off.greet", unknown: true},
		{name: "known absent", set: true, run: "plugin.off.greet", says: "Off is disabled: enable it in Settings → Plugins"},
		{name: "registered", set: true, run: "plugin.off.registered"},
		{name: "unknown to them", set: true, run: "plugin.on.greet", unknown: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r.SetAbsences(nil)
			if tt.set {
				r.SetAbsences(absences{})
			}
			if got := r.WhyAbsent(tt.run); got != tt.says {
				t.Errorf("WhyAbsent = %q, want %q", got, tt.says)
			}
			_, err := r.Invoke(t.Context(), Context{}, tt.run, nil)
			switch {
			case tt.unknown:
				if !errors.Is(err, ErrUnknownCommand) {
					t.Errorf("invoke: %v, want an unknown command", err)
				}
			case tt.says != "":
				var absent *AbsentError
				if !errors.As(err, &absent) || absent.Name != tt.run || err.Error() != tt.says || !errors.Is(err, ErrUnavailable) || IsFailed(err) {
					t.Errorf("invoke: %v", err)
				}
			case err != nil:
				t.Errorf("invoke: %v", err)
			}
			_, err = r.Catalog(CatalogQuery{Name: tt.run})
			var pe *pageapi.Error
			switch {
			case tt.unknown:
				if !errors.As(err, &pe) || pe.Code != pageapi.Invalid {
					t.Errorf("command.list: %v, want invalid", err)
				}
			case tt.says != "":
				if !errors.As(err, &pe) || pe.Code != pageapi.Unavailable || err.Error() != tt.says {
					t.Errorf("command.list: %v, want unavailable", err)
				}
			case err != nil:
				t.Errorf("command.list: %v", err)
			}
		})
	}
}
