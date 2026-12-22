package plugin

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Fuzz targets for the daemon side of plugins (docs/notes/plugins-9-fuzz.md). `make fuzz`
// runs each briefly; regression inputs live in testdata/fuzz/<target>/.

// FuzzDecodePage: an accepted page is stable JSON that is accepted again, so a viewer never
// gets what the daemon itself would refuse.
func FuzzDecodePage(f *testing.F) {
	for _, s := range []string{
		`{"key":"board","title":"Board","summary":"Open runs","model":{"id":9007199254740993},"actions":[{"name":"refresh","label":"Refresh"}],"requests":["save"]}`,
		`{"key":"a","title":"A","model":null}`, `{"KEY":"a","Title":"A"}`, `{}`, `[]`, `{"key":"a","title":"A"}{"key":"b"}`,
	} {
		f.Add([]byte(s))
	}
	f.Fuzz(func(t *testing.T, raw []byte) {
		decode := func(raw []byte) (*pluginsdk.Page, []byte, error) {
			return decodePage(hostkit.ViewUpdateParams{View: raw})
		}
		_, canon, err := decode(raw)
		if err != nil {
			return
		}
		_, again, err := decode(canon)
		if err != nil {
			t.Fatalf("the canonical form is refused: %v\n%s", err, canon)
		}
		if !bytes.Equal(canon, again) {
			t.Fatalf("the canonical form is not byte-stable:\n%s\n%s", canon, again)
		}
	})
}

// FuzzPredicate compiles random when clauses and evaluates them over facts drawn from
// the fuzz input: no panic, bounded compile time, and three-valued logic that agrees
// with itself (!p is not p; p && p and p || p are p).
func FuzzPredicate(f *testing.F) {
	for _, s := range []string{
		"thread && !project", "thread.status == 'busy' || pr.checks.provider in ['github-actions']",
		"pr.checks.name =~ /^(a+)+$/", "jenkins.tags in [1, true, \"x\"]", "((((thread))))",
		"view != null", "!!!!thread", "jenkins.x =~ /é\\/ü/", "x.y == -1.5",
	} {
		f.Add(s, []byte{1, 2, 3})
	}
	f.Fuzz(func(t *testing.T, src string, facts []byte) {
		start := time.Now()
		p, err := CompilePredicate(src)
		if d := time.Since(start); d > 2*time.Second {
			t.Fatalf("compile took %s", d)
		}
		if err != nil {
			return
		}
		lookup := fuzzFacts(facts)
		got := p.eval(lookup)
		if got != triTrue && got != triFalse && got != triUnknown {
			t.Fatalf("eval = %d", got)
		}
		if len(src) > MaxPredicate-20 {
			return
		}
		for _, tt := range []struct {
			src  string
			want tri
		}{
			{"!(" + src + ")", got.not()},
			{"(" + src + ") && (" + src + ")", got},
			{"(" + src + ") || (" + src + ")", got},
		} {
			q, err := CompilePredicate(tt.src)
			if err != nil {
				continue // nested one level too deep
			}
			if g := q.eval(lookup); g != tt.want {
				t.Fatalf("%s = %s, want %s", tt.src, g, tt.want)
			}
		}
	})
}

// fuzzFacts is a lookup whose answers come from b: each fact name hashes to a byte that
// picks a kind and a value.
func fuzzFacts(b []byte) func(string) value {
	return func(name string) value {
		if len(b) == 0 {
			return nullValue
		}
		h := 0
		for _, c := range []byte(name) {
			h = h*31 + int(c)
		}
		x := b[(h&0x7fffffff)%len(b)]
		switch x % 6 {
		case 0:
			return nullValue
		case 1:
			return unknownValue
		case 2:
			return boolValue(x&8 != 0)
		case 3:
			return stringValue(strings.Repeat("a", int(x/6)) + "b")
		case 4:
			return numberValue(float64(x) - 128)
		}
		return stringsValue([]string{"github-actions", strings.Repeat("a", int(x/6))})
	}
}

// FuzzValidateEnvironment checks session/setEnvironment's (and thread/create's and
// terminal/create's env) rules hold for anything pushed.
func FuzzValidateEnvironment(f *testing.F) {
	f.Add([]byte(`{"env":{"A":"1","PATH":"x","CODE_FOUNDRY_X":"y","1BAD":"z"},"pathPrepend":["~/bin","/etc","rel"],"addDirs":["~"],"scope":{"projects":["p"," p ",""]}}`))
	f.Add([]byte(`{"env":{"A":"a\u0000b"},"pathPrepend":["~/a:b","~/../.."]}`))
	home := f.TempDir()
	f.Fuzz(func(t *testing.T, data []byte) {
		var in pluginsdk.Environment
		if json.Unmarshal(data, &in) != nil {
			return
		}
		e, issues := validateEnvironment("p", in, home)
		if len(issues) > maxEnvIssues+1 {
			t.Fatalf("%d issues", len(issues))
		}
		if len(e.Env) > maxEnvKeys {
			t.Fatalf("%d env keys", len(e.Env))
		}
		for k, v := range e.Env {
			if reservedEnvKey(k) || !envKeyPattern.MatchString(k) || len(v) > MaxEnvValue || strings.ContainsRune(v, 0) {
				t.Fatalf("env %q=%q passed", k, v)
			}
		}
		for _, list := range [][]string{e.PathPrepend, e.AddDirs} {
			if len(list) > maxEnvDirs {
				t.Fatalf("%d dirs", len(list))
			}
			for _, d := range list {
				if !filepath.IsAbs(d) || strings.ContainsAny(d, ":\x00\n") || !strings.HasPrefix(d+"/", home+"/") {
					t.Fatalf("dir %q passed", d)
				}
			}
		}
		if e.Scope != nil && len(e.Scope.Projects) > maxScopeEntries {
			t.Fatalf("%d projects", len(e.Scope.Projects))
		}
	})
}

// FuzzManifestCommands checks that a manifest pluginsdk's Validate accepts registers:
// its commands and show commands are valid registry commands (a refusal there leaves
// every command of the plugin unregistered).
func FuzzManifestCommands(f *testing.F) {
	for _, p := range []string{"../../../plugins/examples/hello/plugin.json", "../../../plugins/examples/minimal/plugin.json", "testdata/pyecho/plugin.json"} {
		if b, err := os.ReadFile(filepath.FromSlash(p)); err == nil {
			f.Add(b)
		}
	}
	f.Add([]byte(`{"name":"x","version":"1.0.0","protocol":2,"exec":["a"],"commands":[{"name":"n","title":"N","args":[{"name":"count","type":"int","default":"many"}]}]}`))
	f.Fuzz(func(t *testing.T, data []byte) {
		mf, _, err := pluginsdk.LoadManifest(data)
		if err != nil {
			return
		}
		m := &Manager{}
		reg := command.NewRegistry()
		if err := m.replaceCommands(reg, mf.Name, m.commandsFor(mf.Name, mf)); err != nil {
			t.Fatalf("a valid manifest's commands do not register: %v", err)
		}
	})
}
