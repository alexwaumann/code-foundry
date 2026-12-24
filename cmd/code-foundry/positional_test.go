package main

import (
	"bytes"
	"slices"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// Negative numbers are words, unless a flag takes them as its value (`thread edit --budget -1`).
func TestParseWithPositionalsNegativeNumbers(t *testing.T) {
	tests := []struct {
		name      string
		args      []string
		wantWords []string
		wantUSD   string
		wantJSON  bool
		wantErr   bool
	}{
		{name: "bare negative", args: []string{"-1"}, wantWords: []string{"-1"}},
		{name: "negative decimal after a flag", args: []string{"--json", "-0.5"}, wantWords: []string{"-0.5"}, wantJSON: true},
		{name: "a value flag takes it", args: []string{"--budget", "-1"}, wantUSD: "-1"},
		{name: "= form", args: []string{"--budget=-2"}, wantUSD: "-2"},
		{name: "between words and flags", args: []string{"a", "-3", "--json", "b"}, wantWords: []string{"a", "-3", "b"}, wantJSON: true},
		{name: "after --", args: []string{"--", "-5", "--json"}, wantWords: []string{"-5", "--json"}},
		{name: "not a number is still a flag", args: []string{"-x"}, wantErr: true},
		{name: "dash alone is a word", args: []string{"-"}, wantWords: []string{"-"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stderr bytes.Buffer
			cl := &cli{stderr: &stderr}
			fs := cl.newFlagSet("thread.edit")
			usd := &argFlag{spec: &v1.ArgSpec{Name: "budget", Type: v1.ArgType_ARG_TYPE_STRING}}
			fs.Var(usd, "budget", "")
			asJSON := fs.Bool("json", false, "")
			words, err := cl.parseWithPositionals(fs, tt.args)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v (stderr %q)", err, stderr.String())
			}
			if tt.wantErr {
				return
			}
			if !slices.Equal(words, tt.wantWords) || usd.value != tt.wantUSD || *asJSON != tt.wantJSON {
				t.Errorf("words %q usd %q json %v; want %q %q %v", words, usd.value, *asJSON, tt.wantWords, tt.wantUSD, tt.wantJSON)
			}
		})
	}
}

// A rest positional takes every word left, joined by spaces, after the positionals
// before it took theirs.
func TestAssignPositionalsRest(t *testing.T) {
	str := v1.ArgType_ARG_TYPE_STRING
	key := &v1.ArgSpec{Name: "key", Type: str, Positional: true}
	text := &v1.ArgSpec{Name: "text", Type: str, Positional: true, Rest: true}
	pane := &v1.ArgSpec{Name: "pane", Type: str, Id: true, Positional: true}
	side := &v1.ArgSpec{Name: "side", Type: v1.ArgType_ARG_TYPE_ENUM, EnumValues: []string{"left", "right"}, Positional: true}
	for _, tt := range []struct {
		name  string
		specs []*v1.ArgSpec
		words []string
		want  []string // each flag's value
	}{
		{name: "one word", specs: []*v1.ArgSpec{text}, words: []string{"tabs"}, want: []string{"tabs"}},
		{name: "several words", specs: []*v1.ArgSpec{text}, words: []string{"always", "open", "PRs", "as", "drafts"},
			want: []string{"always open PRs as drafts"}},
		{name: "after an earlier positional", specs: []*v1.ArgSpec{key, text}, words: []string{"k", "a", "b"}, want: []string{"k", "a b"}},
		{name: "no words", specs: []*v1.ArgSpec{text}, words: nil, want: []string{""}},
		{name: "a choice goes past an id", specs: []*v1.ArgSpec{pane, side}, words: []string{"left"}, want: []string{"", "left"}},
		{name: "an id and a choice", specs: []*v1.ArgSpec{pane, side}, words: []string{"p-1", "left"}, want: []string{"p-1", "left"}},
		{name: "no choice of it is the id", specs: []*v1.ArgSpec{pane, side}, words: []string{"up"}, want: []string{"up", ""}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var stderr bytes.Buffer
			cl := &cli{stderr: &stderr}
			fs := cl.newFlagSet("x")
			flags := make([]*argFlag, len(tt.specs))
			var got []string
			for i, s := range tt.specs {
				flags[i] = &argFlag{spec: s}
			}
			if err := cl.assignPositionals(fs, flags, tt.words); err != nil {
				t.Fatalf("err %v, stderr %q", err, stderr.String())
			}
			for _, f := range flags {
				got = append(got, f.value)
			}
			if !slices.Equal(got, tt.want) {
				t.Errorf("values %q, want %q", got, tt.want)
			}
		})
	}
}

// Stray words name the id flag they were probably meant for.
func TestAssignPositionalsHint(t *testing.T) {
	str := v1.ArgType_ARG_TYPE_STRING
	id := &v1.ArgSpec{Name: "id", Type: str, Id: true, ContextBound: true}
	by := &v1.ArgSpec{Name: "by", Type: str, Id: true, DefaultToThreadEnv: true}
	text := &v1.ArgSpec{Name: "text", Type: str, Positional: true}
	run := &v1.ArgSpec{Name: "run", Type: str, Id: true}
	group := &v1.ArgSpec{Name: "group", Type: v1.ArgType_ARG_TYPE_ENUM, EnumValues: []string{"build", "pages"}}
	kind := &v1.ArgSpec{Name: "kind", Type: v1.ArgType_ARG_TYPE_ENUM, EnumValues: []string{"pages", "panel"}}
	tests := []struct {
		name       string
		specs      []*v1.ArgSpec
		words      []string
		wantStderr string
	}{
		{name: "one id flag", specs: []*v1.ArgSpec{id, by}, words: []string{"8f3a"},
			wantStderr: "code-foundry x: unexpected arguments [8f3a] (did you mean --id 8f3a?)\n"},
		{name: "a positional took the id", specs: []*v1.ArgSpec{id, text}, words: []string{"8f3a", "hello"},
			wantStderr: "code-foundry x: unexpected arguments [hello] (the first word is the text; did you mean --id 8f3a?)\n"},
		{name: "two id flags: no guess", specs: []*v1.ArgSpec{id, run}, words: []string{"8f3a"},
			wantStderr: "code-foundry x: unexpected arguments [8f3a]\n"},
		{name: "no id flag", specs: []*v1.ArgSpec{text}, words: []string{"a", "b"},
			wantStderr: "code-foundry x: unexpected arguments [b]\n"},
		{name: "a value of one enum flag", specs: []*v1.ArgSpec{group, id}, words: []string{"pages"},
			wantStderr: "code-foundry x: unexpected arguments [pages] (did you mean --group pages?)\n"},
		{name: "a value of two enum flags: no guess", specs: []*v1.ArgSpec{group, kind}, words: []string{"pages"},
			wantStderr: "code-foundry x: unexpected arguments [pages]\n"},
		{name: "no enum value: the id hint", specs: []*v1.ArgSpec{group, id}, words: []string{"8f3a"},
			wantStderr: "code-foundry x: unexpected arguments [8f3a] (did you mean --id 8f3a?)\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stderr bytes.Buffer
			cl := &cli{stderr: &stderr}
			fs := cl.newFlagSet("x")
			flags := make([]*argFlag, len(tt.specs))
			for i, s := range tt.specs {
				flags[i] = &argFlag{spec: s}
			}
			if err := cl.assignPositionals(fs, flags, tt.words); err == nil || stderr.String() != tt.wantStderr {
				t.Errorf("err %v, stderr %q; want %q", err, stderr.String(), tt.wantStderr)
			}
		})
	}
}

// A repeatable positional (diff.open's path) takes every bare word, after its flag's.
func TestAssignPositionalsRepeatable(t *testing.T) {
	path := func() *v1.ArgSpec {
		return &v1.ArgSpec{Name: "path", Type: v1.ArgType_ARG_TYPE_PATH, Positional: true, Repeatable: true}
	}
	tests := []struct {
		name  string
		flag  []string
		words []string
		want  string
	}{
		{name: "one word", words: []string{"a.go"}, want: "a.go"},
		{name: "several words", words: []string{"a.go", "b.go"}, want: "a.go\nb.go"},
		{name: "after the flag", flag: []string{"a.go"}, words: []string{"b.go", "c.go"}, want: "a.go\nb.go\nc.go"},
		{name: "the flag alone", flag: []string{"a.go", "b.go"}, want: "a.go\nb.go"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stderr bytes.Buffer
			cl := &cli{stderr: &stderr}
			f := &argFlag{spec: path()}
			for _, v := range tt.flag {
				_ = f.Set(v)
			}
			if err := cl.assignPositionals(cl.newFlagSet("x"), []*argFlag{f}, tt.words); err != nil {
				t.Fatalf("err %v, stderr %q", err, stderr.String())
			}
			if f.value != tt.want {
				t.Errorf("value = %q, want %q", f.value, tt.want)
			}
		})
	}
}

// settings.set's key and value are repeatable positionals that take the words in turns. Only
// those that no flag set take turns: `settings set key --value v` gives the word to key. The
// counts are the command's to check (splitSettingPairs), so a word left without its pair is not
// refused here.
func TestAssignPositionalsTurns(t *testing.T) {
	tests := []struct {
		name               string
		keyFlag, valueFlag []string
		words              []string
		wantKey, wantValue string
		wantErr            string
	}{
		{name: "words in turns", words: []string{"a", "1", "b", "2"}, wantKey: "a\nb", wantValue: "1\n2"},
		{name: "one turn keeps a line break", words: []string{"a", "x\ny"}, wantKey: "a", wantValue: "x\ny"},
		{name: "the value by its flag", valueFlag: []string{"dark"}, words: []string{"appearance.theme"}, wantKey: "appearance.theme", wantValue: "dark"},
		{name: "the key by its flag", keyFlag: []string{"appearance.theme"}, words: []string{"dark"}, wantKey: "appearance.theme", wantValue: "dark"},
		{name: "the key by its flag, a line break in the word", keyFlag: []string{"a"}, words: []string{"x\ny"}, wantKey: "a", wantValue: "x\ny"},
		{name: "values by their flag, keys as words", valueFlag: []string{"1", "2"}, words: []string{"a", "b"}, wantKey: "a\nb", wantValue: "1\n2"},
		{name: "counts that differ are the command's to refuse", valueFlag: []string{"1"}, words: []string{"a", "b"}, wantKey: "a\nb", wantValue: "1"},
		{name: "both by their flags, the words after them in turns", keyFlag: []string{"a"}, valueFlag: []string{"1"}, words: []string{"b", "2"}, wantKey: "a\nb", wantValue: "1\n2"},
		{name: "an odd count of words alone", words: []string{"a", "1", "b"}, wantErr: "give the words in turns of key value"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stderr bytes.Buffer
			cl := &cli{stderr: &stderr}
			key := &argFlag{spec: &v1.ArgSpec{Name: "key", Type: v1.ArgType_ARG_TYPE_STRING, Positional: true, Repeatable: true}}
			value := &argFlag{spec: &v1.ArgSpec{Name: "value", Type: v1.ArgType_ARG_TYPE_STRING, Positional: true, Repeatable: true}}
			for _, v := range tt.keyFlag {
				_ = key.Set(v)
			}
			for _, v := range tt.valueFlag {
				_ = value.Set(v)
			}
			err := cl.assignPositionals(cl.newFlagSet("settings set"), []*argFlag{key, value}, tt.words)
			if tt.wantErr != "" {
				if !ended(err, exits(2)) || !strings.Contains(stderr.String(), tt.wantErr) {
					t.Fatalf("err %v, stderr %q, want %q", err, stderr.String(), tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("err %v, stderr %q", err, stderr.String())
			}
			if key.value != tt.wantKey || value.value != tt.wantValue {
				t.Errorf("key %q value %q, want %q %q", key.value, value.value, tt.wantKey, tt.wantValue)
			}
		})
	}
}

// Repeated values travel joined by newlines, so one holding a newline would become two paths.
func TestRepeatableValueRefusesNewline(t *testing.T) {
	spec := &v1.ArgSpec{Name: "path", Type: v1.ArgType_ARG_TYPE_PATH, Positional: true, Repeatable: true}
	t.Run("a flag", func(t *testing.T) {
		f := &argFlag{spec: spec}
		if err := f.Set("line\nbreak.go"); err == nil || !strings.Contains(err.Error(), "cannot hold a newline") {
			t.Errorf("err = %v", err)
		}
		if f.set {
			t.Error("the value was kept")
		}
	})
	t.Run("a word", func(t *testing.T) {
		var stderr bytes.Buffer
		cl := &cli{stderr: &stderr}
		f := &argFlag{spec: spec}
		if err := cl.assignPositionals(cl.newFlagSet("x"), []*argFlag{f}, []string{"a.go", "line\nbreak.go"}); !ended(err, exits(2)) {
			t.Fatalf("err = %v", err)
		}
		if !strings.Contains(stderr.String(), "cannot hold a newline") {
			t.Errorf("stderr = %q", stderr.String())
		}
	})
	t.Run("a flag that is not repeatable keeps it", func(t *testing.T) {
		f := &argFlag{spec: &v1.ArgSpec{Name: "note", Type: v1.ArgType_ARG_TYPE_STRING}}
		if err := f.Set("two\nlines"); err != nil || f.value != "two\nlines" {
			t.Errorf("value %q, err %v", f.value, err)
		}
	})
}

// Each of a repeatable path's values resolves against the CLI's cwd; a single path, with a
// newline in its name, stays one path.
func TestAbsPaths(t *testing.T) {
	cl := &cli{getwd: func() (string, error) { return "/repo", nil }}
	tests := []struct {
		in         string
		repeatable bool
		want       string
	}{
		{"a.go", true, "/repo/a.go"},
		{"a.go\nsub/b.go\n/abs/c.go", true, "/repo/a.go\n/repo/sub/b.go\n/abs/c.go"},
		{"a\nb", false, "/repo/a\nb"},
	}
	for _, tt := range tests {
		got, err := cl.absPaths(tt.in, tt.repeatable)
		if err != nil || got != tt.want {
			t.Errorf("absPaths(%q, %t) = %q, %v; want %q", tt.in, tt.repeatable, got, err, tt.want)
		}
	}
}
