package pageapi

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

// What a caller without a page can read and watch, and why not the rest.
func TestResource(t *testing.T) {
	tests := []struct {
		name  string
		watch bool
		want  string // in the error, or none
	}{
		{"pr.get", true, ""},
		{"thread.get", false, ""},
		{"thread.item", true, "cannot be watched"},
		{"pr.merge", false, "is not a resource"},
		{"pr.open", false, "is not a resource"},
		{"file.url", false, "only for an open page"},
		{"companion.status", false, "only for an open page of a plugin"},
		{"plugin.enable", false, `there is no resource "plugin.enable"`},
	}
	for _, tc := range tests {
		op, err := Resource(tc.name, tc.watch)
		if tc.want == "" {
			if err != nil || op.Name != tc.name {
				t.Errorf("%s (watch %v): %q, %v", tc.name, tc.watch, op.Name, err)
			}
			continue
		}
		if err == nil || CodeOf(err) != Invalid || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s (watch %v): %v, want invalid with %q", tc.name, tc.watch, err, tc.want)
		}
	}
	for _, op := range Resources() {
		if _, err := Resource(op.Name, false); err != nil {
			t.Error(err)
		}
	}
}

func TestCallerArgs(t *testing.T) {
	for name, want := range map[string][]string{
		"thread.get": {"id"},
		"pr.get":     {"repo", "number", "thread", "fresh"},
		"pr.list":    {"repo", "branch", "relation", "state", "query", "fresh", "limit"},
	} {
		op, _ := Lookup(name)
		args := op.CallerArgs()
		if got := Names(args); !slices.Equal(got, want) {
			t.Errorf("%s takes %q, want %q", name, got, want)
		}
		for _, f := range args {
			if (f.Name == "thread" || f.Name == "id") && !f.Optional {
				t.Errorf("%s: %s must be given", name, f.Name)
			}
		}
	}
}

type branchOfTree struct {
	Name     string          `json:"name"`
	At       time.Time       `json:"at"`
	Children []*branchOfTree `json:"children"`
	Leaf     *struct {
		Color string `json:"color"`
	} `json:"leaf,omitempty"`
}

func TestPaths(t *testing.T) {
	tree := NewRead[None, branchOfTree]("test.tree", AnyPage)
	want := []string{"name", "at", "children", "leaf", "leaf.color"}
	if got := tree.Paths(); !slices.Equal(got, want) {
		t.Errorf("paths %q, want %q", got, want)
	}
}

// The results have no field for a secret: what pages, plugins and the command line read is
// shown, logged and given to a model.
func TestNoSecrets(t *testing.T) {
	secret := regexp.MustCompile(`(?i)token|secret|passw|credential|api_?key|private_?key|cookie|authorization`)
	// How many tokens a model was given or gave.
	counts := []string{"contextTokens", "epochContextTokens", "inputTokens", "outputTokens"}
	for _, op := range Operations() {
		if op.Kind != Read {
			continue
		}
		for _, path := range op.Paths() {
			field := path[strings.LastIndex(path, ".")+1:]
			if secret.MatchString(field) && !slices.Contains(counts, field) {
				t.Errorf("%s gives %s, which looks like a secret", op.Name, path)
			}
		}
	}
}

func TestCodeOf(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want ErrorCode
	}{
		{nil, ""},
		{errors.New("no"), Failed},
		{Errorf(NotFound, "gone"), NotFound},
		{fmt.Errorf("read: %w", Errorf(Changed, "moved")), Changed},
	} {
		if got := CodeOf(tc.err); got != tc.want {
			t.Errorf("CodeOf(%v) = %q, want %q", tc.err, got, tc.want)
		}
	}
}

func TestKeepsValue(t *testing.T) {
	want := map[ErrorCode]bool{
		Invalid: false, NotFound: false, Changed: false, TooLarge: false, TooMany: false, Untrusted: false,
		Unavailable: true, Timeout: true, Cancelled: true, Declined: true, ConfirmationRequired: true, Gesture: true, Failed: true,
	}
	for _, c := range ErrorCodes() {
		keeps, decided := want[c]
		if !decided || c.KeepsValue() != keeps {
			t.Errorf("%s: KeepsValue() = %v, want %v (decided: %v)", c, c.KeepsValue(), keeps, decided)
		}
	}
	if !ErrorCode("of-a-later-app").KeepsValue() {
		t.Error("a code from later is not treated as failed")
	}
}
