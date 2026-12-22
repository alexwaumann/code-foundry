package plugin

import (
	"strings"
	"testing"
)

func TestCompilePredicateErrors(t *testing.T) {
	tests := []struct{ src, want string }{
		{"", "expected a fact or a value"},
		{"thread &&", "expected a fact or a value"},
		{"(thread", `expected ")"`},
		{"thread.nope", `unknown fact "thread.nope"`},
		{"pr.foo", `unknown fact "pr.foo"`},
		{"jenkins", `a plugin's fact is <plugin>.<key>`},
		{`thread.status == "thread" == true`, "comparisons do not chain"},
		{`project.repo =~ "x"`, "needs a /regular expression/"},
		{`project.repo =~ /(/`, "regular expression"},
		{`/x/`, "unexpected"},
		{`"a" in [thread]`, "a list holds literals"},
		{`"unterminated`, "unterminated string"},
		{`thread & project`, `unexpected "&"`},
		{`thread.id == 1.2.3`, "bad number"},
		{`thread.status == "needs attention"`, `thread.status is never "needs attention": write "attention"`},
		{`thread.status in ["busy", "working"]`, `thread.status is never "working": it is one of busy, idle, attention, error`},
		{`"FAILURE" in pr.checks.conclusion`, `pr.checks.conclusion is never "FAILURE": write "failure"`},
		{`!(pr.checks.conclusion in ["TIMED_OUT"])`, `write "timed-out"`},
		{`pr.checks.conclusion =~ /^(FAILURE|TIMED_OUT)$/`, "pr.checks.conclusion never matches"},
		{strings.Repeat("!", 40) + "thread", "nested too deeply"},
		{strings.Repeat("a", MaxPredicate+1), "longer than"},
	}
	for _, tt := range tests {
		t.Run(tt.src, func(t *testing.T) {
			_, err := CompilePredicate(tt.src)
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("CompilePredicate(%q) = %v, want an error with %q", tt.src, err, tt.want)
			}
		})
	}
}

func TestPredicateEval(t *testing.T) {
	facts := map[string]value{
		"thread":             boolValue(true),
		"thread.pr":          boolValue(true),
		"thread.status":      stringValue("busy"),
		"thread.pr.number":   numberValue(42),
		"thread.pr.url":      stringValue("https://github.com/o/r/pull/42"),
		"thread.pr.urls":     stringsValue([]string{"https://github.com/o/r/pull/42", "https://github.com/o/r/pull/7"}),
		"project":            boolValue(false),
		"project.repo":       stringValue("acme/payments"),
		"thread.branch":      nullValue,
		"pr.checks.provider": stringsValue([]string{"github-actions", "status"}),
		"pr.checks.url":      stringsValue([]string{"https://jenkins.corp.example/job/1"}),
		"pr.checks.name":     unknownValue,
		"jenkins.running":    boolValue(true),
		"jenkins.count":      numberValue(0),
		"jenkins.tags":       stringsValue(nil),
	}
	lookup := func(n string) value {
		if v, ok := facts[n]; ok {
			return v
		}
		return nullValue
	}
	tests := []struct {
		src  string
		want tri
	}{
		{"thread", triTrue},
		{"!thread", triFalse},
		{"project", triFalse},
		{"thread.branch", triFalse},
		{"jenkins.missing", triFalse},
		{"jenkins.count", triFalse},
		{"jenkins.tags", triFalse},
		{"thread && thread.pr", triTrue},
		{"thread && project", triFalse},
		{"project || thread", triTrue},
		{`thread.status == "busy"`, triTrue},
		{`thread.status != "busy"`, triFalse},
		{`thread.status == 'idle'`, triFalse},
		{`thread.pr.number == 42`, triTrue},
		{`thread.pr.number == "42"`, triFalse},
		{`thread.pr.url == "https://github.com/o/r/pull/7"`, triFalse},
		{`thread.pr.urls == "https://github.com/o/r/pull/7"`, triTrue},
		{`thread.pr.urls != "https://github.com/o/r/pull/7"`, triFalse},
		{`thread.pr.url =~ /\/pull\/4\d$/`, triTrue},
		{`pr.checks.url =~ /^https:\/\/jenkins\.corp\.example\//`, triTrue},
		{`project.repo in ["acme/payments", "acme/web"]`, triTrue},
		{`project.repo in ["acme/web"]`, triFalse},
		{`"github-actions" in pr.checks.provider`, triTrue},
		{`"buildkite" in pr.checks.provider`, triFalse},
		{`pr.checks.provider == "status"`, triTrue},
		{`thread.branch == null`, triTrue},
		{`thread.branch != null`, triFalse},
		{`thread.branch == "main"`, triFalse},
		{`thread.branch != "main"`, triTrue},
		{`jenkins.running == true`, triTrue},
		{`!(thread && !jenkins.running)`, triTrue},
		{`thread && (project || jenkins.running)`, triTrue},
		// Unknown (async) facts: three-valued.
		{`pr.checks.name`, triUnknown},
		{`"x" in pr.checks.name`, triUnknown},
		{`!pr.checks.name`, triUnknown},
		{`pr.checks.name && project`, triFalse},
		{`pr.checks.name || thread`, triTrue},
		{`pr.checks.name && thread`, triUnknown},
		{`pr.checks.name =~ /x/`, triUnknown},
	}
	for _, tt := range tests {
		t.Run(tt.src, func(t *testing.T) {
			p, err := CompilePredicate(tt.src)
			if err != nil {
				t.Fatal(err)
			}
			if got := p.eval(lookup); got != tt.want {
				t.Errorf("%s = %s, want %s", tt.src, got, tt.want)
			}
		})
	}
}

// What is in a partial list decides a comparison, and what is not in it may be missing.
func TestPredicatePartialList(t *testing.T) {
	partial := func(ss ...string) value {
		v := stringsValue(ss)
		v.partial = true
		return v
	}
	facts := map[string]value{
		"all.name":  stringsValue([]string{"build", "test"}),
		"all.none":  stringsValue(nil),
		"some.name": partial("build", "test"),
		"some.none": partial(),
		"ci.job":    stringValue("deploy"),
	}
	for _, tt := range []struct {
		src  string // of the list $
		all  tri    // $ is complete
		some tri    // $ is partial
	}{
		{`$.name`, triTrue, triTrue},
		{`$.none`, triFalse, triUnknown},
		{`!$.none`, triTrue, triUnknown},
		{`"test" in $.name`, triTrue, triTrue},
		{`"deploy" in $.name`, triFalse, triUnknown},
		{`!("test" in $.name)`, triFalse, triFalse},
		{`!("deploy" in $.name)`, triTrue, triUnknown},
		{`$.name in ["deploy", "test"]`, triTrue, triTrue},
		{`$.name in ["deploy"]`, triFalse, triUnknown},
		{`ci.job in $.name`, triFalse, triUnknown},
		{`$.name == "test"`, triTrue, triTrue},
		{`$.name == "deploy"`, triFalse, triUnknown},
		{`$.name != "test"`, triFalse, triFalse},
		{`$.name != "deploy"`, triTrue, triUnknown},
		{`"deploy" != $.name`, triTrue, triUnknown},
		{`$.name == all.name`, triTrue, triTrue},
		{`$.name =~ /^te/`, triTrue, triTrue},
		{`$.name =~ /^de/`, triFalse, triUnknown},
		{`!($.name =~ /^de/)`, triTrue, triUnknown},
		// Every one, and none but these.
		{`"build" in $.name && "test" in $.name`, triTrue, triTrue},
		{`"build" in $.name && "deploy" in $.name`, triFalse, triUnknown},
		{`"deploy" in $.name || "test" in $.name`, triTrue, triTrue},
		{`!($.name =~ /^[^bt]/)`, triTrue, triUnknown},
		// What the missing ones are does not matter.
		{`$.name == null`, triFalse, triFalse},
		{`$.name != null`, triTrue, triTrue},
		{`$.name in []`, triFalse, triFalse},
		{`ci.unset in $.name`, triFalse, triFalse},
		{`$.name == all.none`, triFalse, triFalse},
	} {
		for list, want := range map[string]tri{"all": tt.all, "some": tt.some} {
			src := strings.ReplaceAll(tt.src, "$", list)
			t.Run(src, func(t *testing.T) {
				p, err := CompilePredicate(src)
				if err != nil {
					t.Fatal(err)
				}
				got := p.eval(func(n string) value {
					if v, ok := facts[n]; ok {
						return v
					}
					return nullValue
				})
				if got != want {
					t.Errorf("%s, want %s", got, want)
				}
			})
		}
	}
}

func TestPredicateFacts(t *testing.T) {
	p, err := CompilePredicate(`thread && ("github-actions" in pr.checks.provider || jenkins.hasPipeline) && thread`)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(p.facts, ","); got != "jenkins.hasPipeline,pr.checks.provider,thread" {
		t.Errorf("facts = %s", got)
	}
	var nilP *Predicate
	if nilP.eval(func(string) value { return nullValue }) != triTrue {
		t.Error("a nil predicate is not true")
	}
}

func TestValueFromJSON(t *testing.T) {
	tests := []struct {
		in      any
		want    value
		wantErr bool
	}{
		{nil, nullValue, false},
		{true, boolValue(true), false},
		{"x", stringValue("x"), false},
		{3.0, numberValue(3), false},
		{[]any{"a", 1.0}, value{k: vList, list: []value{stringValue("a"), numberValue(1)}}, false},
		{[]any{[]any{}}, value{}, true},
		{map[string]any{}, value{}, true},
	}
	for _, tt := range tests {
		got, err := valueFromJSON(tt.in, 0)
		if (err != nil) != tt.wantErr || (!tt.wantErr && !valuesEqual(got, tt.want)) {
			t.Errorf("valueFromJSON(%v) = %+v, %v", tt.in, got, err)
		}
	}
}
