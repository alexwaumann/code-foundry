package skills_test

import (
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bridge"
	"github.com/alexwaumann/code-foundry/internal/pagelib"
	"github.com/alexwaumann/code-foundry/internal/skills"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// pagesSkillFiles are the code-foundry-pages skill's files.
var pagesSkillFiles = []string{"code-foundry-pages/SKILL.md", "code-foundry-pages/reference/examples.md",
	"code-foundry-pages/reference/storage-and-apis.md", "code-foundry-pages/reference/earlier-pages.md", "code-foundry-pages/reference/verbs.md", "code-foundry-pages/reference/react.md",
	"code-foundry-pages/reference/components.md", "code-foundry-pages/reference/errors-and-limits.md",
	"code-foundry-pages/reference/welcome.md",
	"code-foundry-pages/reference/welcome.html"}

// cfRun is a cf.run call in a skill file with a literal verb and an args object:
// cf.run("verb", { a: x, "b-c": y }).
var cfRun = regexp.MustCompile(`cf\.run\("([a-z.-]+)",\s*\{([^}]*)\}`)

// cfInvoke is a cf.invoke call with a literal action and an object of arguments.
var cfInvoke = regexp.MustCompile(`cf\.invoke\("([a-z.-]+)",\s*\{([^}]*)\}`)

// backticked is a `word` in a table cell.
var backticked = regexp.MustCompile("`([a-zA-Z.-]+)`")

// cfCall is a call in the first cell of a table of actions or verbs: `cf.invoke("pr.merge")`.
var cfCall = regexp.MustCompile("`cf\\.(invoke|run)\\(\"([a-z.-]+)\"\\)`")

// calledIn is the names that a table's first cell calls, every one with cf.<fn>. A row says which of
// the two calls it is of by itself, since who greps for a name sees no more than its row.
func calledIn(t *testing.T, cell, fn string) []string {
	t.Helper()
	var names []string
	for _, m := range cfCall.FindAllStringSubmatch(cell, -1) {
		if m[1] != fn {
			t.Errorf("%s: called with cf.%s in the table of cf.%s", cell, m[1], fn)
		}
		names = append(names, m[2])
	}
	if len(names) == 0 || strings.Count(cell, "`") != 2*len(names) {
		t.Errorf("%s: a name is not written as its call, cf.%s(…)", cell, fn)
	}
	return names
}

// cfWatch is a cf.watch call with a literal resource and, where it has one, the list it selects
// in the same call.
var cfWatch = regexp.MustCompile(`cf\.watch\("([a-z.]+)",(?:[^;]*?select: \[([^\]]*)\])?`)

// quoted is a "word" of such a list.
var quoted = regexp.MustCompile(`"([a-zA-Z.]+)"`)

// hasField says whether a result of type t has the field at path, through lists to their rows.
func hasField(t reflect.Type, path string) bool {
	for path != "" {
		for t.Kind() == reflect.Pointer || t.Kind() == reflect.Slice {
			t = t.Elem()
		}
		name, rest, _ := strings.Cut(path, ".")
		if t.Kind() != reflect.Struct {
			return false
		}
		i := slices.IndexFunc(pageapi.Fields(t), func(f pageapi.Field) bool { return f.Name == name })
		if i < 0 {
			return false
		}
		t, path = pageapi.Fields(t)[i].Type, rest
	}
	return true
}

// argKey is one key of such an args object: a bare name or a quoted one.
var argKey = regexp.MustCompile(`(?:^|,)\s*(?:"([a-z-]+)"|([a-z][a-zA-Z]*))\s*:`)

// bridgeHeaderLine is the line of bridge.js's header comment starting with prefix.
func bridgeHeaderLine(t *testing.T, prefix string) string {
	t.Helper()
	for _, line := range strings.Split(string(bridge.Script()), "\n") {
		if rest, ok := strings.CutPrefix(line, " *   "); ok && strings.HasPrefix(rest, prefix) {
			return rest
		}
	}
	t.Fatalf("bridge.js's header has no line for %s", prefix)
	return ""
}

// The pages skill (bridge-3-skill): the bridge as the script serves it, every error code,
// and examples that call real verbs with real args. Its rules are in
// rules_test.go.
func TestRenderPagesSkill(t *testing.T) {
	src := realSources(t)
	files, err := skills.Render(src)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range pagesSkillFiles {
		if len(files[p]) == 0 {
			t.Fatalf("%s is missing or empty", p)
		}
	}
	// The first-run instructions name the page where PlaceWelcome writes it.
	for _, p := range []string{skills.Pages + "/reference/welcome.md", skills.Help + "/SKILL.md"} {
		if want := "`/Users/ada/.code-foundry/pages/welcome.html`"; !strings.Contains(string(files[p]), want) {
			t.Errorf("%s does not name the welcome page as %s", p, want)
		}
	}
	p := skills.Pages + "/SKILL.md"
	body := string(files[p])
	fm := frontmatter(t, p, files[p])
	if fm["name"] != skills.Pages {
		t.Errorf("name %q", fm["name"])
	}
	// Model-invocable and in the slash menu, like help and plugin.
	if _, ok := fm["user-invocable"]; ok {
		t.Errorf("user-invocable is set")
	}
	if desc := strings.Trim(fm["description"], `"`); desc == "" || strings.Contains(desc, `"`) {
		t.Errorf("description %q (want one, with no inner quotes)", desc)
	}

	// The API block is bridge.js's header, verbatim, for what a page calls.
	for _, api := range []string{"cf.read(", "cf.watch(", "cf.invoke(", "cf.fetch(", "cf.run(", "cf.storage("} {
		line := bridgeHeaderLine(t, api)
		if !strings.Contains(body, "\n"+line+"\n") {
			t.Errorf("SKILL.md lacks bridge.js's header line %q", line)
		}
	}
	errors := string(files[skills.Pages+"/reference/errors-and-limits.md"])
	for _, code := range pageapi.ErrorCodes() {
		if !strings.Contains(errors, "  - `"+string(code)+"`: ") {
			t.Errorf("errors-and-limits.md does not say what to do on %s", code)
		}
	}
	// Reads it names are reads of cf.read and cf.watch.
	readOnly := map[string]bool{}
	args := map[string][]string{}
	for _, c := range src.Commands {
		readOnly[c.GetName()] = c.GetReadOnly()
		args[c.GetName()] = []string{} // a verb with no args is a verb too
		for _, a := range c.GetArgs() {
			args[c.GetName()] = append(args[c.GetName()], a.GetName())
		}
	}
	for _, v := range []string{"thread.read", "thread.list", "pr.get", "settings.get"} {
		if op, ok := pageapi.Lookup(v); !ok || op.Kind != pageapi.Read || !strings.Contains(body, v) {
			t.Errorf("%s is named as a read but is none (or not named)", v)
		}
	}

	// Every cf.run in the skill calls a real verb with its real args.
	n := 0
	for _, f := range pagesSkillFiles {
		for _, m := range cfRun.FindAllStringSubmatch(string(files[f]), -1) {
			n++
			verb, obj := m[1], m[2]
			known, ok := args[verb]
			if !ok {
				t.Errorf("%s: cf.run(%q): no such verb", f, verb)
				continue
			}
			if op, is := pageapi.Lookup(verb); is && op.Needs != pageapi.InstalledPlugin && !strings.HasSuffix(f, "earlier-pages.md") {
				t.Errorf("%s: cf.run(%q) is refused: it is an operation", f, verb)
				continue
			}
			for _, k := range argKey.FindAllStringSubmatch(obj, -1) {
				name := k[1] + k[2]
				if !slices.Contains(known, name) {
					t.Errorf("%s: cf.run(%q) passes %q, not one of its args %v", f, verb, name, known)
				}
			}
		}
	}
	// Most of what a page does is an operation now, which cf.run refuses: one call shows that the
	// pattern still matches.
	if n < 1 {
		t.Errorf("found %d cf.run calls in the pages skill; the pattern no longer matches", n)
	}

	// Every cf.invoke in the skill names a declared action with its arguments, and so does each row
	// of the actions table.
	invokes := 0
	isAction := func(f, name string) (pageapi.Operation, bool) {
		op, ok := pageapi.Lookup(name)
		if !ok || op.Kind == pageapi.Read {
			t.Errorf("%s: %q is no action", f, name)
		}
		return op, ok
	}
	hasArg := func(op pageapi.Operation, name string) bool {
		return slices.ContainsFunc(op.OutsideArgs(), func(a pageapi.Field) bool { return a.Name == name })
	}
	for _, f := range pagesSkillFiles {
		for _, m := range cfInvoke.FindAllStringSubmatch(string(files[f]), -1) {
			invokes++
			op, ok := isAction(f, m[1])
			for _, k := range argKey.FindAllStringSubmatch(m[2], -1) {
				if name := k[1] + k[2]; ok && !hasArg(op, name) {
					t.Errorf("%s: cf.invoke(%q) passes %q, which it does not take", f, m[1], name)
				}
			}
		}
	}
	if invokes < 3 {
		t.Errorf("found %d cf.invoke calls in the pages skill; the pattern no longer matches", invokes)
	}
	actionsRef := string(files[skills.Pages+"/reference/verbs.md"])
	_, actions, _ := strings.Cut(actionsRef, "| Action | Args |\n")
	actions, _, _ = strings.Cut(actions, "\n\n")
	for _, line := range strings.Split(actions, "\n") {
		cols := strings.Split(line, " | ")
		if len(cols) != 2 || !strings.HasPrefix(line, "| `") {
			continue
		}
		var ops []pageapi.Operation
		for _, v := range calledIn(t, cols[0], "invoke") {
			if op, ok := isAction("actions table", v); ok {
				ops = append(ops, op)
			}
		}
		for _, a := range backticked.FindAllStringSubmatch(cols[1], -1) {
			if !slices.ContainsFunc(ops, func(op pageapi.Operation) bool { return hasArg(op, a[1]) }) {
				t.Errorf("actions table: %q is not an argument of %s", a[1], cols[0])
			}
		}
	}

	// "Verbs pages use": each row's verbs are real, its backticked words are their args,
	// and the marks match the registry (read: read-only; asks: a confirmation).
	confirms := map[string]bool{}
	for _, c := range src.Commands {
		confirms[c.GetName()] = c.GetRequiresConfirmation()
	}
	// In reference/verbs.md (page-library: moved out of SKILL.md for the React skeleton).
	verbsRef := string(files[skills.Pages+"/reference/verbs.md"])
	_, table, _ := strings.Cut(verbsRef, "| Verb | Args |\n")
	rows := 0
	for _, line := range strings.Split(table, "\n") {
		cols := strings.Split(line, " | ")
		if len(cols) != 2 || !strings.HasPrefix(line, "| `") {
			continue
		}
		rows++
		verbs := calledIn(t, cols[0], "run")
		var known []string
		for _, v := range verbs {
			if _, ok := args[v]; !ok {
				t.Errorf("verbs table: no such verb %q", v)
			}
			known = append(known, args[v]...)
			if strings.Contains(cols[0], "(read)") != readOnly[v] && len(verbs) == 1 {
				t.Errorf("verbs table: %s marked read %v, registry %v", v, strings.Contains(cols[0], "(read)"), readOnly[v])
			}
			if strings.Contains(cols[0], "(asks") && !confirms[v] {
				t.Errorf("verbs table: %s marked as asking first but has no confirmation", v)
			}
		}
		for _, a := range backticked.FindAllStringSubmatch(cols[1], -1) {
			if !slices.Contains(known, a[1]) && a[1] != "headSha" {
				t.Errorf("verbs table: %q is not an arg of %s", a[1], cols[0])
			}
		}
	}
	// Fewer as verbs become actions, of cf.invoke's table; none would mean the pattern broke.
	if rows == 0 {
		t.Errorf("verbs table has %d rows", rows)
	}

	// What a page watches is a declared resource that can be watched, with fields it has.
	watches := 0
	for _, f := range pagesSkillFiles {
		for _, m := range cfWatch.FindAllStringSubmatch(string(files[f]), -1) {
			watches++
			op, ok := pageapi.Lookup(m[1])
			if !ok || !op.Watch {
				t.Errorf("%s: cf.watch(%q): no such resource to watch", f, m[1])
				continue
			}
			for _, path := range quoted.FindAllStringSubmatch(m[2], -1) {
				if !hasField(op.Result(), path[1]) {
					t.Errorf("%s: cf.watch(%q) selects %q, which it does not have", f, m[1], path[1])
				}
			}
		}
	}
	if watches < 3 {
		t.Errorf("found %d cf.watch calls in the pages skill; the pattern no longer matches", watches)
	}

	// reference/components.md names every @cf/ui export, as built (internal/pagelib's
	// ui-exports.json), one line each with what it is, and no name that is not one.
	comps := string(files[skills.Pages+"/reference/components.md"])
	exports := pagelib.UIExports()
	if len(exports) < 50 {
		t.Fatalf("pagelib.UIExports() has %d names; run make pagelib", len(exports))
	}
	for _, name := range exports {
		if !strings.Contains(comps, "\n- `"+name+"`: ") {
			t.Errorf("reference/components.md has no line for @cf/ui's %s", name)
		}
	}
	for _, m := range regexp.MustCompile("\n- `([A-Za-z]+)`: ").FindAllStringSubmatch(comps, -1) {
		if !slices.Contains(exports, m[1]) {
			t.Errorf("reference/components.md lists %s, which @cf/ui does not export", m[1])
		}
	}
	react := string(files[skills.Pages+"/reference/react.md"])
	// What a page loads and the import map, from pagelib.
	for _, want := range []string{pagelib.JSXPath, pagelib.UICSSPath, pagelib.TailwindPath, "/cf/v1/theme.css", "/cf/v1/bridge.js"} {
		if !strings.Contains(react, want) {
			t.Errorf("reference/react.md lacks %q", want)
		}
	}
	for _, im := range pagelib.ImportMap {
		if !strings.Contains(react, "`"+im.Specifier+"`") {
			t.Errorf("reference/react.md does not name the import %s", im.Specifier)
		}
	}
	if regexp.MustCompile(`(src|href)="https?:`).MatchString(react) {
		t.Error("reference/react.md loads something from the internet")
	}

	// The entry and help skills route pages to it; ThreadPrompt is checked in its package.
	if !strings.Contains(string(files[skills.Entry+"/SKILL.md"]), "the code-foundry-pages skill first") {
		t.Error("entry SKILL.md does not route pages to code-foundry-pages")
	}
	if !strings.Contains(string(files[skills.Help+"/SKILL.md"]), "the code-foundry-pages skill") {
		t.Error("help SKILL.md does not point at code-foundry-pages")
	}
}
