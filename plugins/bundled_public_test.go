package plugins_test

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/pagelib"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A built-in view is made with the public API, as any plugin can be (docs/PLUGIN-VIEWS.md,
// sections 1 and 5): a user who copies it, or writes one like it, has all that it has. The
// compiler holds the names it types to the SDK's declarations (scripts/bundled-plugins.sh); these
// tests hold what the compiler lets through, `as any` and names it cannot see, in every bundled
// package, since each is one that may become a kind's built-in.

// sdkModule is the module of a plugin's view: `view`, its hooks and its parts.
const sdkModule = "@cf/view"

// sources are the TypeScript sources of each bundled package, by its name: path → text without
// its comments.
func sources(t *testing.T) map[string]map[string]string {
	t.Helper()
	out := map[string]map[string]string{}
	dirs, err := os.ReadDir("bundled")
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range dirs {
		src := filepath.Join("bundled", d.Name(), "src")
		if _, err := os.Stat(src); err != nil {
			continue // plain HTML, CSS and JavaScript: none of the app's
		}
		files := map[string]string{}
		err := filepath.WalkDir(src, func(p string, e fs.DirEntry, err error) error {
			if err != nil || e.IsDir() || !(strings.HasSuffix(p, ".ts") || strings.HasSuffix(p, ".tsx")) {
				return err
			}
			b, err := os.ReadFile(p)
			files[filepath.ToSlash(p)] = withoutComments(string(b))
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		out[d.Name()] = files
	}
	if len(out) == 0 {
		t.Fatal("no bundled package has TypeScript sources")
	}
	return out
}

// withoutComments is TypeScript with each comment made blank, lines kept: what is in a string or a
// template stays.
func withoutComments(s string) string {
	b := []byte(s)
	for i := 0; i < len(b); i++ {
		switch c := b[i]; {
		case c == '"' || c == '\'' || c == '`':
			for i++; i < len(b) && b[i] != c; i++ {
				if b[i] == '\\' {
					i++
				}
			}
		case c == '/' && i+1 < len(b) && b[i+1] == '/':
			for ; i < len(b) && b[i] != '\n'; i++ {
				b[i] = ' '
			}
		case c == '/' && i+1 < len(b) && b[i+1] == '*':
			for ; i < len(b) && !(b[i] == '*' && i+1 < len(b) && b[i+1] == '/'); i++ {
				if b[i] != '\n' {
					b[i] = ' '
				}
			}
			if i+1 < len(b) {
				b[i], b[i+1] = ' ', ' '
				i++
			}
		}
	}
	return string(b)
}

// lineOf is the 1-based line of offset at in s.
func lineOf(s string, at int) int { return strings.Count(s[:at], "\n") + 1 }

var (
	// staticImport is import ... from "x", export ... from "x" and import "x"; 1 or 2 the module.
	staticImport = regexp.MustCompile(`(?m)(?:^|[;}\s])(?:import|export)\s[^;"'` + "`" + `]*?\bfrom\s*["']([^"']+)["']|(?:^|[;}\s])import\s*["']([^"']+)["']`)
	// dynamicImport is import(…) and require(…); 1 what is in the parentheses, up to the first ).
	dynamicImport = regexp.MustCompile(`\b(?:import|require)\s*\(([^)]*)\)`)
)

// allowedModule says whether a built-in may import the module m: the SDK's, which the host's
// import map gives every plugin (internal/pagelib ImportMap), and the package's own files.
func allowedModule(m string) bool {
	if m == sdkModule || strings.HasPrefix(m, "./") || strings.HasPrefix(m, "../") {
		return true
	}
	return slices.ContainsFunc(pagelib.ImportMap, func(i pagelib.Import) bool { return i.Specifier == m })
}

// dynamicImports that are not a module named in the text, each with the reason it is one of
// the package's own files.
var dynamicImports = map[string]string{
	"bundled/file-viewer/src/kinds/pdf.tsx": "PDF.js, which the package ships in ui/vendor (vendor.txt), by its address beside the page",
}

func TestBuiltInImportsThePublicSDKOnly(t *testing.T) {
	var sdk []string
	for _, i := range pagelib.ImportMap {
		sdk = append(sdk, i.Specifier)
	}
	allowed := sdkModule + ", " + strings.Join(sdk, ", ")
	for pkg, files := range sources(t) {
		for p, src := range files {
			for _, m := range staticImport.FindAllStringSubmatchIndex(src, -1) {
				mod := src[m[2]:m[3]]
				if m[2] < 0 {
					mod = src[m[4]:m[5]]
				}
				switch {
				case !allowedModule(mod):
					t.Errorf("%s:%d: imports %q. A built-in view imports what any plugin can (%s) and its own files: use what they have, or put the code in the package", p, lineOf(src, m[0]), mod, allowed)
				case strings.HasPrefix(mod, "."):
					if to := path.Join(path.Dir(p), mod); !strings.HasPrefix(to, "bundled/"+pkg+"/") {
						t.Errorf("%s:%d: imports %q, which is outside the package. A copy of the package has to be complete: put the code in it", p, lineOf(src, m[0]), mod)
					}
				}
			}
			for _, m := range dynamicImport.FindAllStringSubmatchIndex(src, -1) {
				arg := strings.TrimSpace(src[m[2]:m[3]])
				if strings.HasPrefix(src[m[0]:], "require") {
					t.Errorf("%s:%d: require(%s). A page is a module: import it", p, lineOf(src, m[0]), arg)
					continue
				}
				if lit, ok := literal(arg); ok && allowedModule(lit) {
					continue
				}
				if _, ok := dynamicImports[p]; !ok {
					t.Errorf("%s:%d: import(%s) of what the text does not name. Import a module of the SDK or of the package by its name, so that this test can check it; one of the package's own files that only an address reaches goes in dynamicImports with the reason", p, lineOf(src, m[0]), arg)
				}
			}
		}
	}
	for p := range dynamicImports {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("dynamicImports names %s, which is gone: take it out", p)
		}
	}
}

// hostReach is what reaches the app other than through the SDK: its messages, its globals, the
// frame's parent. What it is called by, and what to write instead.
var hostReach = []struct {
	re      *regexp.Regexp
	instead string
}{
	{regexp.MustCompile(`\bpostMessage\b|\bMessageChannel\b|\bMessagePort\b`), "a built-in sends nothing to the app itself: call the operation with view.invoke, view.read or view.watch from @cf/view"},
	{regexp.MustCompile(`addEventListener\(\s*["']message["']|\bonmessage\b`), "a built-in hears the app through @cf/view only: view.subscribe for its snapshot, view.watch for a value"},
	{regexp.MustCompile(`["'` + "`" + `]cf:[a-z]`), "the app's messages are the SDK's own and change with it: use what @cf/view gives"},
	{regexp.MustCompile(`\bcfView\b|\b(?:window|globalThis|self)\s*\.\s*cf\b|\b(?:window|globalThis|self)\s*\[\s*["']cf`), "the globals are what the SDK is made of: import view from @cf/view"},
	{regexp.MustCompile(`\b(?:window|globalThis|self)\s*\.\s*(?:parent|top|opener|frameElement)\b|\bwebkit\s*\.\s*messageHandlers\b`), "a built-in sees its own page only: what it needs of the window is an operation, called with @cf/view"},
}

func TestBuiltInReachesTheAppThroughTheSDKOnly(t *testing.T) {
	for _, files := range sources(t) {
		for p, src := range files {
			for _, h := range hostReach {
				for _, m := range h.re.FindAllStringIndex(src, -1) {
					t.Errorf("%s:%d: %s: %s", p, lineOf(src, m[0]), strings.TrimSpace(src[m[0]:m[1]]), h.instead)
				}
			}
		}
	}
}

// nameCall is a call that names an operation: view.invoke, read, watch and prefetch, the hook
// useResource, and each of them however it was reached (a method of `view`, or taken out of it).
var nameCall = regexp.MustCompile(`(?:^|[^\w$])(invoke|read|watch|prefetch|useResource)\s*(?:<[^()]*?>)?\s*\(`)

var (
	// declaredString is const NAME = "x"; 1 the name, 2 the text.
	declaredString = regexp.MustCompile(`\bconst\s+([A-Za-z_$][\w$]*)\s*(?::\s*[\w.<>\[\] |"']+)?=\s*["']([^"'\n]*)["']`)
	// declaredObject is the start of const NAME = { or const NAME: Type = {; 1 the name.
	declaredObject = regexp.MustCompile(`\bconst\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*\{`)
	// member is key: "x" in an object; 1 the key, 2 the text.
	member = regexp.MustCompile(`([A-Za-z_$][\w$]*|"[^"]*"|'[^']*')\s*:\s*["']([^"'\n]*)["']\s*(?:,|$)`)
	// localFunction is function NAME( or const NAME = (…) =>, a package's own function; 1 or 2 the name.
	localFunction = regexp.MustCompile(`\bfunction\s+([A-Za-z_$][\w$]*)\s*[(<]|\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>`)
)

// objects are the package's const objects whose every member is a string: name → member → text.
func objects(src string) map[string]map[string]string {
	out := map[string]map[string]string{}
	for _, m := range declaredObject.FindAllStringSubmatchIndex(src, -1) {
		body := enclosed(src, m[1]-1)
		members := map[string]string{}
		rest := body
		for _, mm := range member.FindAllStringSubmatch(body, -1) {
			members[strings.Trim(mm[1], `"'`)] = mm[2]
			rest = strings.Replace(rest, mm[0], "", 1)
		}
		if len(members) > 0 && strings.Trim(rest, " \t\n,") == "" {
			out[src[m[2]:m[3]]] = members
		}
	}
	return out
}

// literal is the text of a string written whole, and whether arg is one.
func literal(arg string) (string, bool) {
	arg = strings.TrimSpace(arg)
	if len(arg) >= 2 && (arg[0] == '"' || arg[0] == '\'' || arg[0] == '`') && arg[len(arg)-1] == arg[0] && !strings.ContainsAny(arg[1:len(arg)-1], `"'`+"`$") {
		return arg[1 : len(arg)-1], true
	}
	return "", false
}

// firstArg is the first argument of the call whose "(" is at open, as written.
func firstArg(src string, open int) string { return inside(src, open, true) }

// enclosed is what is between the bracket at open and the one that closes it.
func enclosed(src string, open int) string { return inside(src, open, false) }

// inside is what follows the bracket at open, up to the one that closes it, or with first up to
// the first comma beside it.
func inside(src string, open int, first bool) string {
	depth := 0
	for i := open + 1; i < len(src); i++ {
		switch c := src[i]; c {
		case '"', '\'', '`':
			for i++; i < len(src) && src[i] != c; i++ {
				if src[i] == '\\' {
					i++
				}
			}
		case '(', '[', '{':
			depth++
		case ')', ']', '}':
			if depth == 0 {
				return src[open+1 : i]
			}
			depth--
		case ',':
			if first && depth == 0 {
				return src[open+1 : i]
			}
		}
	}
	return src[open+1:]
}

var (
	quoted = regexp.MustCompile(`"[^"]*"|'[^']*'`)
	// noise is what a name passes through and keeps: a cast, a choice of two, parentheses.
	noise = regexp.MustCompile(`\bas\s+(?:any|const|unknown|never|keyof\s+\w+|[\w.]+(?:<[^>]*>)?)|\bsatisfies\s+[\w.]+|[?:()|&!]|\s+`)
	ident = regexp.MustCompile(`^[A-Za-z_$][\w$]*$`)
)

// indexed is NAME[…] or NAME.key; 1 the name, 2 the key after a dot.
var indexed = regexp.MustCompile(`([A-Za-z_$][\w$]*)\s*(?:\[[^\]]*\]|\.\s*([A-Za-z_$][\w$]*))`)

// namesOf are the operation names that the argument arg can be: each string in it, each const of
// the package that it names, and of a const object every member it may be. ok is false when
// anything else is left, a name that this test cannot know.
func namesOf(arg string, consts map[string]string, objs map[string]map[string]string) (names []string, ok bool) {
	for _, q := range quoted.FindAllString(arg, -1) {
		names = append(names, q[1:len(q)-1])
	}
	arg = quoted.ReplaceAllString(arg, " ")
	arg = indexed.ReplaceAllStringFunc(arg, func(x string) string {
		m := indexed.FindStringSubmatch(x)
		obj, known := objs[m[1]]
		if !known {
			return x
		}
		if v, one := obj[m[2]]; one {
			names = append(names, v)
			return " "
		}
		if m[2] != "" {
			return x // a member that it does not have
		}
		for _, v := range obj {
			names = append(names, v)
		}
		return " "
	})
	rest := noise.ReplaceAllString(arg, " ")
	for w := range strings.FieldsSeq(rest) {
		if v, known := consts[w]; known && ident.MatchString(w) {
			names = append(names, v)
			continue
		}
		return names, false
	}
	return names, len(names) > 0
}

// opCall is one name that a package gives to a call: where, which call, and the name.
type opCall struct {
	at, call, name string
}

// opCalls are every name each package gives to a call that names an operation, and the calls
// whose name this test cannot know.
func opCalls(t *testing.T, files map[string]string) (calls []opCall, unknown []string) {
	t.Helper()
	consts := map[string]string{}
	objs := map[string]map[string]string{}
	for _, src := range files {
		for _, m := range declaredString.FindAllStringSubmatch(src, -1) {
			consts[m[1]] = m[2]
		}
		for name, members := range objects(src) {
			objs[name] = members
		}
	}
	for p, src := range files {
		// The file's own functions of those names: what they call is checked where they call it.
		own := map[string]bool{}
		for _, m := range localFunction.FindAllStringSubmatch(src, -1) {
			own[m[1]+m[2]] = true
		}
		for _, m := range nameCall.FindAllStringSubmatchIndex(src, -1) {
			call, open := src[m[2]:m[3]], m[1]-1
			before := strings.TrimRight(src[:m[2]], " \t")
			switch {
			case strings.HasSuffix(before, "function"): // its declaration
				continue
			case own[call] && !strings.HasSuffix(before, "."):
				continue
			}
			arg := strings.TrimSpace(firstArg(src, open))
			if arg == "" {
				continue // a stream's read(), nothing of the app's
			}
			at := fmt.Sprintf("%s:%d", p, lineOf(src, m[2]))
			names, ok := namesOf(arg, consts, objs)
			if !ok {
				unknown = append(unknown, fmt.Sprintf("%s: %s(%s)", at, call, arg))
				continue
			}
			for _, n := range names {
				calls = append(calls, opCall{at: at, call: call, name: n})
			}
		}
	}
	return calls, unknown
}

// takes says whether the call takes the operation op, and what it is if not.
func takes(call string, op pageapi.Operation) (bool, string) {
	switch call {
	case "invoke":
		return op.Kind == pageapi.Action || op.Kind == pageapi.Navigation, "a read, which view.read or view.watch takes"
	case "read":
		return op.Kind == pageapi.Read, "an " + string(op.Kind) + ", which view.invoke takes"
	case "watch", "useResource":
		return op.Kind == pageapi.Read && op.Watch, "not one that can be watched: read it with view.read"
	case "prefetch":
		return op.Prefetch(), "not one that a page may read ahead: prefetch takes a read that can be watched, or one whose arguments name its value"
	}
	return false, "unknown"
}

func TestBuiltInNamesPublicOperationsOnly(t *testing.T) {
	for _, files := range sources(t) {
		calls, unknown := opCalls(t, files)
		for _, u := range unknown {
			t.Errorf("%s: the operation's name is not written out. Write it as a string, or as a const of one in the package, so that this test can check that it is public", u)
		}
		for _, c := range calls {
			op, ok := pageapi.Lookup(c.name)
			if !ok {
				t.Errorf("%s: %s(%q): no public operation has that name. A built-in calls only what any plugin can: one of pluginsdk/pageapi's (docs/PLUGIN-ACTIONS.md)", c.at, c.call, c.name)
				continue
			}
			if ok, what := takes(c.call, op); !ok {
				t.Errorf("%s: %s(%q): %s is %s", c.at, c.call, c.name, c.name, what)
			}
		}
	}
}

// A page in a global tab has no thread and no file of its own (internal/store/plugin
// scopeOf), so the host never offers it an operation that needs one (offers in page_open.go):
// the call is refused when the user presses the button. A package whose every surface is global
// is held to that here. One with a surface of another scope may be in a thread's tab, which the
// code cannot tell, so it is not checked.
func TestGlobalBuiltInCallsNoTabOperation(t *testing.T) {
	for pkg, files := range sources(t) {
		if !globalOnly(t, pkg) {
			continue
		}
		calls, _ := opCalls(t, files)
		for _, problem := range tabOperations(calls) {
			t.Error(problem)
		}
	}
}

// globalOnly says whether every surface of the bundled package pkg is global.
func globalOnly(t *testing.T, pkg string) bool {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("bundled", pkg, "plugin.json"))
	if err != nil {
		t.Fatal(err)
	}
	var m struct {
		Surfaces []struct {
			Scope string `json:"scope"`
		} `json:"surfaces"`
	}
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("%s: %v", pkg, err)
	}
	for _, s := range m.Surfaces {
		if s.Scope != string(pluginsdk.ScopeGlobal) {
			return false
		}
	}
	return len(m.Surfaces) > 0
}

// tabOperations are the calls of a global page that name an operation it is never offered.
func tabOperations(calls []opCall) (problems []string) {
	for _, c := range calls {
		op, ok := pageapi.Lookup(c.name)
		switch {
		case !ok:
		case op.Needs == pageapi.LinkedThread:
			problems = append(problems, fmt.Sprintf("%s: %s(%q) acts on the thread of the page's own tab, and a global page has none: the host refuses it. Do it another way that any page may, or leave it out", c.at, c.call, c.name))
		case op.Needs == pageapi.OwnFile:
			problems = append(problems, fmt.Sprintf("%s: %s(%q) works on the file of the page's own File tab, and a global page has none: the host refuses it", c.at, c.call, c.name))
		}
	}
	return problems
}

func TestTabOperationsFindsWhatAGlobalPageIsRefused(t *testing.T) {
	got := tabOperations([]opCall{{at: "a.tsx:1", call: "invoke", name: "thread.archive"}, {at: "a.tsx:2", call: "invoke", name: "thread.open"}})
	if len(got) != 1 || !strings.Contains(got[0], `"thread.archive"`) {
		t.Errorf("tabOperations = %q, want one problem about thread.archive alone", got)
	}
}

// What `as any`, a const or a table of names hides from the compiler is still a name this test
// checks; a name it cannot work out is one it refuses.
func TestOpCallsSeesThroughWhatTheCompilerLetsBy(t *testing.T) {
	files := map[string]string{"a.tsx": withoutComments(`
		const SECRET = "made.up";
		const verbs = { go: "pr.merge", stop: "pr.mrege" } as const;
		view.invoke("pr.closs" as any, target);
		view.read(SECRET as any, {});
		view.invoke(verbs[key], target);
		const { watch } = view; watch<any>("pr.get", target);
		view.invoke(name, target);
		// view.invoke("in.a.comment")
	`)}
	calls, unknown := opCalls(t, files)
	var got []string
	for _, c := range calls {
		got = append(got, c.call+" "+c.name)
	}
	slices.Sort(got)
	want := []string{"invoke pr.closs", "invoke pr.merge", "invoke pr.mrege", "read made.up", "watch pr.get"}
	if !slices.Equal(got, want) {
		t.Errorf("opCalls found %q, want %q", got, want)
	}
	if len(unknown) != 1 || !strings.Contains(unknown[0], "invoke(name") {
		t.Errorf("opCalls could not work out %q, want only invoke(name, …)", unknown)
	}
}

// The coarse half of "the built-ins support everything" (docs/PLUGIN-VIEWS.md, section 2): every
// public operation about a kind's target is called somewhere in its built-in's sources, or listed
// with the reason it is not. It catches an operation that nobody wired; whether the view does all
// that the operation can is its own tests'.

// targets are the operations about a kind's target, by the arguments that name it.
var targets = map[string]func(pageapi.Operation) bool{
	"pr": func(op pageapi.Operation) bool { return names(op, "repo", "number") },
}

// names says whether op takes all of the arguments args, each required.
func names(op pageapi.Operation, args ...string) bool {
	for _, a := range args {
		if !slices.ContainsFunc(op.Args(), func(f pageapi.Field) bool { return f.Name == a && !f.Optional }) {
			return false
		}
	}
	return true
}

// supports are the packages held to support their kind, each with what it does not call and why.
var supports = []struct {
	kind, pkg string
	gaps      map[string]string
}{
	{"pr", "pull-requests", map[string]string{
		"pr.reviewers": "who to ask for a review is found in the app's Request a Review dialog, which the page opens with pr.request-review and ask",
	}},
}

func TestBuiltInSupportsEveryOperationOfItsKind(t *testing.T) {
	all := sources(t)
	for _, s := range supports {
		files, ok := all[s.pkg]
		if !ok {
			t.Errorf("%s: no such bundled package", s.pkg)
			continue
		}
		for _, problem := range unsupported(t, s.kind, s.pkg, files, s.gaps) {
			t.Error(problem)
		}
	}
}

// The check itself finds what a view leaves out, and a gap that is stale.
func TestUnsupportedFindsWhatIsLeftOut(t *testing.T) {
	files := map[string]string{"a.tsx": `view.invoke("pr.merge", target); view.read("pr.image", target)`}
	got := strings.Join(unsupported(t, "pr", "fake", files, map[string]string{
		"pr.image":    "stale",
		"thread.list": "not about the target",
	}), "\n")
	for _, want := range []string{"never calls pr.close", "calls pr.image now", "lists thread.list as a gap of the kind \"pr\", which is not about"} {
		if !strings.Contains(got, want) {
			t.Errorf("unsupported did not say %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "never calls pr.merge") {
		t.Errorf("unsupported flagged pr.merge, which is called:\n%s", got)
	}
}

// unsupported says what the package pkg, the view of kind, leaves out of its target's operations,
// and what in its gaps is stale.
func unsupported(t *testing.T, kind, pkg string, files map[string]string, gaps map[string]string) (problems []string) {
	t.Helper()
	about, ok := targets[kind]
	if !ok {
		return []string{fmt.Sprintf("no target is known for the kind %q: say in targets which arguments name it", kind)}
	}
	calls, _ := opCalls(t, files)
	called := map[string]bool{}
	for _, c := range calls {
		called[c.name] = true
	}
	for _, op := range pageapi.Operations() {
		_, gap := gaps[op.Name]
		switch {
		case !about(op) && gap:
			problems = append(problems, fmt.Sprintf("%s lists %s as a gap of the kind %q, which is not about its target: take it out", pkg, op.Name, kind))
		case !about(op):
		case called[op.Name] && gap:
			problems = append(problems, fmt.Sprintf("%s calls %s now: take it out of its gaps", pkg, op.Name))
		case !called[op.Name] && !gap:
			problems = append(problems, fmt.Sprintf("%s, the %q view, never calls %s (%s). Call it where the view offers it, or list it in its gaps with the reason", pkg, kind, op.Name, op.Doc))
		}
	}
	for name := range gaps {
		if _, ok := pageapi.Lookup(name); !ok {
			problems = append(problems, fmt.Sprintf("%s lists %s, which is no operation: take it out", pkg, name))
		}
	}
	slices.Sort(problems)
	return problems
}
