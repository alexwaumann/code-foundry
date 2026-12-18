package command_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// changing is data whose read of one resource gives another answer each time, so that a
// command which read it twice would show two answers.
type changing struct {
	*commandtest.Data
	resource string
	answers  []any
}

// changingData gives r data that answers resource with next(n) on its nth read, from 1.
func changingData(r *command.Registry, resource string, next func(n int) any) *changing {
	c := &changing{resource: resource}
	c.Data = commandtest.WithData(r).AnswerFunc(resource, func(json.RawMessage) (any, error) {
		v := next(len(c.answers) + 1)
		c.answers = append(c.answers, v)
		return v, nil
	})
	return c
}

// readOnce checks that res, a command's, read the resource once and shows that answer: its
// text has want, and its --json is what the read gave.
func readOnce(t *testing.T, c *changing, res command.Result, want string) {
	t.Helper()
	if len(c.answers) != 1 {
		t.Fatalf("%s read %d times", c.resource, len(c.answers))
	}
	if !strings.Contains(res.Message, want) {
		t.Errorf("text lacks %q:\n%s", want, res.Message)
	}
	got, err := json.Marshal(res.JSON)
	if err != nil {
		t.Fatal(err)
	}
	read, _ := json.Marshal(c.answers[0])
	if string(got) != string(read) {
		t.Errorf("--json %s, the read gave %s", got, read)
	}
}

// mustJSON is v as JSON.
func mustJSON(t *testing.T, v any) string {
	t.Helper()
	// As the command line prints it (intent.go): encoding/json spells a time with fewer digits
	// of a second than the read does when the last are zeros.
	b, err := publicrecord.Encode(v, "result")
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
