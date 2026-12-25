package skills_test

import (
	"io/fs"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

var (
	// invoked is an action's result kept under a name: `const t = await cfView.invoke("thread.new", …)`.
	invoked = regexp.MustCompile(`\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+(?:cfView|view|cf)\.invoke\(\s*["']([a-z][a-z0-9.-]*)["']`)
	// envelope is what every call of a page resolves with (PageResult in @cf/view).
	envelope = []string{"ok", "data", "message", "code", "error"}
)

// TestInvokeResults reads what the skills' examples take from an action's result: the fields of
// the result every call resolves with, and below data those of what the action declares it gives.
// Neither a page that runs nor the types see an example in a text that is wrong.
func TestInvokeResults(t *testing.T) {
	ops := map[string]reflect.Type{}
	for _, op := range pageapi.Operations() {
		ops[op.Name] = op.Result()
	}
	found := 0
	files := os.DirFS("files")
	err := fs.WalkDir(files, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(files, p)
		if err != nil {
			return err
		}
		text := string(b)
		for _, m := range invoked.FindAllStringSubmatchIndex(text, -1) {
			name, op := text[m[2]:m[3]], text[m[4]:m[5]]
			result, ok := ops[op]
			if !ok {
				continue // a view's own action, or a name that pages_test finds
			}
			found++
			after := text[m[1]:]
			if end := strings.Index(after, "```"); end >= 0 {
				after = after[:end]
			}
			// Up to where the name is bound again: a parameter of a callback, another const.
			n := regexp.QuoteMeta(name)
			if again := regexp.MustCompile(`\b(?:const|let|var)\s+` + n + `\b|\(\s*` + n + `\s*[,)]|\b` + n + `\s*=>`).FindStringIndex(after); again != nil {
				after = after[:again[0]]
			}
			used := regexp.MustCompile(`\b` + n + `((?:\??\.[A-Za-z_]\w*)+)`)
			for _, u := range used.FindAllStringSubmatch(after, -1) {
				path := strings.Split(strings.TrimPrefix(strings.ReplaceAll(u[1], "?", ""), "."), ".")
				switch {
				case !slices.Contains(envelope, path[0]):
					t.Errorf("%s: %s.%s: %s resolves with { %s }; what it gives is in %s.data", p, name, path[0], op, strings.Join(envelope, ", "), name)
				case path[0] == "data" && len(path) > 1 && !hasField(result, strings.Join(path[1:], ".")):
					t.Errorf("%s: %s.%s: %s gives no %s (pageapi %v)", p, name, strings.Join(path, "."), op, strings.Join(path[1:], "."), result)
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if found < 5 {
		t.Errorf("found %d examples that keep an action's result; the pattern has gone stale", found)
	}
}
