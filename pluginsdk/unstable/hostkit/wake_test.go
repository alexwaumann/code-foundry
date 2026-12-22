package hostkit

import (
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestCheckWakeArg(t *testing.T) {
	type argSpec struct {
		typ  pageapi.PluginWakeArgType
		enum []string
	}
	for _, tt := range []struct {
		arg  argSpec
		v    string
		want string // "" valid
	}{
		{argSpec{}, "anything at all", ""},
		{argSpec{}, "", "empty"},
		{argSpec{}, "two\nlines", "one line"},
		{argSpec{}, strings.Repeat("a", maxWakeArgLen+1), "longer"},
		{argSpec{typ: "int"}, "12", ""},
		{argSpec{typ: "int"}, "1.5", "integer"},
		{argSpec{typ: "bool"}, "true", ""},
		{argSpec{typ: "bool"}, "yes", "true or false"},
		{argSpec{typ: "enum", enum: []string{"a"}}, "a", ""},
		{argSpec{typ: "enum", enum: []string{"a"}}, "b", "one of"},
		{argSpec{typ: "duration"}, "1m30s", ""},
		{argSpec{typ: "duration"}, "-1s", "over zero"},
		{argSpec{typ: "duration"}, "10", "duration"},
	} {
		err := CheckWakeArg(tt.arg.typ, tt.arg.enum, tt.v)
		switch {
		case tt.want == "" && err != nil:
			t.Errorf("%s %q: %v", tt.arg.typ, tt.v, err)
		case tt.want != "" && (err == nil || !strings.Contains(err.Error(), tt.want)):
			t.Errorf("%s %q: error %v, want %q", tt.arg.typ, tt.v, err, tt.want)
		}
	}
}

func TestMatchWake(t *testing.T) {
	for _, tt := range []struct {
		name        string
		args, match map[string]string
		want        bool
	}{
		{"no args match anything", nil, map[string]string{"pr": "a/b#1"}, true},
		{"no args, no match", nil, nil, true},
		{"equal", map[string]string{"pr": "a/b#1"}, map[string]string{"pr": "a/b#1"}, true},
		{"fewer args match broadly", map[string]string{"pr": "a/b#1"}, map[string]string{"pr": "a/b#1", "conclusion": "failure"}, true},
		{"other value", map[string]string{"pr": "a/b#1"}, map[string]string{"pr": "a/b#2"}, false},
		{"arg missing from the match", map[string]string{"pr": "a/b#1", "conclusion": "failure"}, map[string]string{"pr": "a/b#1"}, false},
		{"args, empty match", map[string]string{"every": "2s"}, nil, false},
	} {
		if got := MatchWake(tt.args, tt.match); got != tt.want {
			t.Errorf("%s: MatchWake = %v", tt.name, got)
		}
	}
}
