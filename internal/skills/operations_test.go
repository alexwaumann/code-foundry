package skills_test

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// TestSkillOperationsResolve is TestSkillFilesResolve for the page operations: every
// cf.read/watch/invoke, cfView's and view's, and every useResource that a skill file writes
// with a literal name must name an operation of that kind, with arguments it takes and fields
// it has. And a Go fence's pageapi.X and pluginsdk.X must be declared. A rename in the
// contract otherwise leaves the skills sending the model into a call that fails.
func TestSkillOperationsResolve(t *testing.T) {
	ops := operationsByName()
	decls := goDeclarations(t)
	calls := 0
	err := filepath.WalkDir("files", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || strings.HasSuffix(p, "earlier-pages.md") {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		problems, n := checkOperations(ops, string(b))
		calls += n
		problems = append(problems, checkGoNames(decls, string(b))...)
		for _, pr := range problems {
			t.Errorf("%s: %s", p, pr)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	readmes, err := pluginReadmes()
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range readmes {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		problems, n := checkOperations(ops, string(b))
		calls += n
		for _, pr := range problems {
			t.Errorf("%s: %s", p, pr)
		}
	}
	// Far fewer than the files hold means the pattern stopped matching.
	if calls < 60 {
		t.Errorf("read %d operation calls in the skill files; the pattern no longer matches", calls)
	}
}

// The planted mistakes: a renamed operation, argument or field looks exactly like them.
func TestOperationsChecker(t *testing.T) {
	ops := operationsByName()
	for _, tt := range []struct {
		name, text string
		want       []string
	}{
		{"fine", `cfView.read("pr.get", { repo, number }, { select: ["pullRequest.title"] })`, nil},
		{"spread and a variable", `cfView.invoke("pr.merge", { ...pr, head, method }, { yes: true }); view.read("thread.list", args)`, nil},
		{"useResource", `useResource("pr.get", { repo, number }, { select: ["pullRequest.title", "pullRequest.checks.state"] })`, nil},
		{"a bare list", `useResource("pr.get", { repo, number }, ["title"])`, []string{`pr.get: give the fields in the options, as { select: [...] }`}},
		{"wrapped", "cf.watch(\"pr.get\", {repo, number}, set, {select: [\"commit.checks.items.name\",\n  \"commit.checks.items.status\"]})", nil},
		{"no operation", `cf.read("pr.summary", { repo, number })`, []string{`no operation "pr.summary"`}},
		{"an action read", `cfView.read("pr.merge", {})`, []string{`pr.merge is an action, not a read`}},
		{"a read that is not watched", `cf.watch("diff.file", {})`, []string{`diff.file cannot be watched`}},
		{"a read invoked", `cf.invoke("pr.get", {})`, []string{`pr.get is a read: read or watch it`}},
		{"old argument", `cfView.read("git.branch.list", { projectId: id })`, []string{`git.branch.list takes no argument "projectId"`}},
		{"old field", `useResource("pr.get", pr, { select: ["pullRequest.title", "isDraft"] })`, []string{`pr.get has no field "isDraft"`}},
		{"a signal alone", `cfView.read("file.read", { path }, signal)`, []string{`file.read: give the signal in the options, as { signal }`}},
		{"a signal in the options", `cfView.read("file.read", { path }, { signal: controller.signal })`, nil},
		{"a page's read in a terminal", "code-foundry plugin check board main --read pr.get --args '{\"repo\":\"o/r\",\"number\":4}' --select pullRequest.title", nil},
		{"an old field in a terminal", "code-foundry plugin check board main --read worktree.list --args '{\"projectId\":\"p\"}' --select worktrees.branchName", []string{`worktree.list takes no argument "projectId"`, `worktree.list has no field "worktrees.branchName"`}},
		{"a read's command", "`code-foundry pr get <repo>\n  <n> --json --select commit.sha`; `code-foundry worktree list --watch --select items.branch`", nil},
		{"a read's command with an old field", "```\ncode-foundry thread list --json\ncode-foundry worktree list --project p \\\n  --watch --select worktrees.branchName\n```", []string{`worktree.list has no field "worktrees.branchName"`}},
		{"another command", "`code-foundry pr merge <repo> <n> --select x`", nil},
		{"a table", "| \"pr.get\" | `{ repo, number }` | One. |\n| `worktree.list` | `{ project }`. Its checkouts. |", nil},
		{"a table of two", "| \"action.runs\", \"action.output\" | `{ project? }`, `{ run }` | The runs. |", nil},
		{"a gone operation in a table", "| \"pr.summary\" | `{ repo, number }` | One. |", []string{`no operation "pr.summary"`}},
		{"an old argument in a table", "| `worktree.list` | `{ projectId }`. Its checkouts. |", []string{`worktree.list takes no argument "projectId"`}},
		{"a watch column", "| \"pr.get\" | `{ repo, number }` | yes | `commit` with `checks`. |", nil},
		{"a wrong watch column", "| \"diff.file\" | `{ project }` | yes | `exists`, `isDraft`. |", []string{`diff.file: watch says yes`, `diff.file has no field "isDraft"`}},
	} {
		got, _ := checkOperations(ops, tt.text)
		if !slices.Equal(got, tt.want) {
			t.Errorf("%s: got %q, want %q", tt.name, got, tt.want)
		}
	}
}

func operationsByName() map[string]pageapi.Operation {
	out := map[string]pageapi.Operation{}
	for _, op := range pageapi.Operations() {
		out[op.Name] = op
	}
	return out
}

var operationCall = regexp.MustCompile(`\b(?:(?:cfView|cf|view)\.(read|watch|invoke)|(useResource))\(\s*"([a-z][a-z0-9.-]*)"`)

// checkOperations checks the calls in some text, and the rows of its tables that name
// operations, and says how many it read.
func checkOperations(ops map[string]pageapi.Operation, text string) (problems []string, calls int) {
	for _, m := range cliRead.FindAllStringSubmatch(text, -1) {
		calls++
		problems = append(problems, checkCLIRead(ops, m[1], m[2], m[3])...)
	}
	for _, call := range commandCalls(text) {
		if name, sel := commandRead(ops, call); name != "" {
			calls++
			problems = append(problems, checkCLIRead(ops, name, "", sel)...)
		}
	}
	for line := range strings.Lines(text) {
		if p, ok := checkRow(ops, line); ok {
			calls++
			problems = append(problems, p...)
		}
	}
	for _, m := range operationCall.FindAllStringSubmatchIndex(text, -1) {
		calls++
		how := "useResource"
		if m[2] >= 0 {
			how = text[m[2]:m[3]]
		}
		name := text[m[6]:m[7]]
		op, ok := ops[name]
		if !ok {
			problems = append(problems, fmt.Sprintf("no operation %q", name))
			continue
		}
		if why := wrongKind(op, how); why != "" {
			problems = append(problems, why)
			continue
		}
		args := callArgs(text[m[7]+1:])
		if len(args) > 1 {
			problems = append(problems, wrongArgs(op, args[1])...)
		}
		for _, a := range args[min(2, len(args)):] {
			problems = append(problems, wrongFields(op, a)...)
		}
		// The options are an object: the clients refuse a list or a signal on its own.
		if how != "watch" && len(args) > 2 && strings.HasPrefix(args[2], "[") {
			problems = append(problems, fmt.Sprintf("%s: give the fields in the options, as { select: [...] }", op.Name))
		}
		if how != "watch" && how != "useResource" && len(args) > 2 && bareSignal.MatchString(args[2]) {
			problems = append(problems, fmt.Sprintf("%s: give the signal in the options, as { signal }", op.Name))
		}
	}
	return problems, calls
}

var (
	rowName   = regexp.MustCompile("^\\s*[\"`]([a-z][a-z0-9-]*(?:\\.[a-z][a-z0-9-]*)+)[\"`]")
	rowObject = regexp.MustCompile("`\\{([^`]*)\\}`")
	rowField  = regexp.MustCompile("`([a-z][A-Za-z]*)`")
	rowKey    = regexp.MustCompile(`^([A-Za-z_]\w*)\??\s*(?::|$)`)
)

// checkRow checks a table row whose first cell names operations ("pr.get", or several) and
// whose second gives their arguments as `{ repo, number }`: each must be one of theirs.
func checkRow(ops map[string]pageapi.Operation, line string) ([]string, bool) {
	cells := strings.Split(strings.ReplaceAll(line, `\|`, "/"), "|")
	if len(cells) < 4 || strings.TrimSpace(cells[0]) != "" {
		return nil, false
	}
	takes := map[string]bool{}
	var names, unknown []string
	for _, n := range strings.Split(cells[1], ",") {
		m := rowName.FindStringSubmatch(n)
		if m == nil {
			continue
		}
		op, ok := ops[m[1]]
		if !ok {
			unknown = append(unknown, m[1])
			continue
		}
		names = append(names, op.Name)
		for _, f := range slices.Concat(op.CallerArgs(), op.OutsideArgs()) {
			takes[f.Name] = true
		}
	}
	// A row with arguments is of operations, and names none that is gone.
	var out []string
	if rowObject.MatchString(cells[2]) {
		for _, n := range unknown {
			out = append(out, fmt.Sprintf("no operation %q", n))
		}
	}
	if len(names) == 0 {
		return out, len(out) > 0
	}
	for _, obj := range rowObject.FindAllStringSubmatch(cells[2], -1) {
		for _, part := range splitTop(obj[1]) {
			k := rowKey.FindStringSubmatch(part)
			if k != nil && !takes[k[1]] {
				out = append(out, fmt.Sprintf("%s takes no argument %q", strings.Join(names, ", "), k[1]))
			}
		}
	}
	// A "Watch" column says yes or no, and the data comes after it.
	data := 3
	if w := strings.TrimSpace(cells[3]); len(cells) > 5 && (w == "yes" || w == "no") {
		data = 4
		for _, n := range names {
			if ops[n].Watch != (w == "yes") {
				out = append(out, fmt.Sprintf("%s: watch says %s", n, w))
			}
		}
	}
	// The cell after the arguments says what the data has: a field in it is one of the
	// result's, or an argument or an error code that it speaks of.
	if len(cells) > data+1 {
		for _, f := range rowField.FindAllStringSubmatch(cells[data], -1) {
			if !takes[f[1]] && !slices.Contains(pageapi.ErrorCodes(), pageapi.ErrorCode(f[1])) &&
				!slices.ContainsFunc(names, func(n string) bool { return hasSegment(ops[n], f[1]) }) {
				out = append(out, fmt.Sprintf("%s has no field %q", strings.Join(names, ", "), f[1]))
			}
		}
	}
	return out, true
}

// hasSegment reports whether some path of the result goes through a field of that name.
func hasSegment(op pageapi.Operation, name string) bool {
	return slices.ContainsFunc(op.Paths(), func(p string) bool { return slices.Contains(strings.Split(p, "."), name) })
}

// cliRead is a page's read in a terminal, `plugin check --read <name>`, with the --args and
// --select that follow it on its line.
var cliRead = regexp.MustCompile(`--read ([a-z][a-z0-9.-]*)(?:[ \t\\\n]+--args '([^']*)')?(?:[ \t\\\n]+--select ([^\s]+))?`)

// commandCalls are the calls of code-foundry in text, each up to the next one or the end of
// the code it is in: a call wraps in prose, and in a block after a backslash.
func commandCalls(text string) []string {
	var out []string
	for _, call := range strings.Split(text, "code-foundry ")[1:] {
		call, _, _ = strings.Cut(call, "`")
		out = append(out, call)
	}
	return out
}

// selectArg is the fields that a call selects, and commandWord a word of a command's name.
var (
	selectArg   = regexp.MustCompile(`--select ([^\s]+)`)
	commandWord = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)
)

// commandRead is the read that call is the command of, by the longest run of its first words
// that names one (`pr get <repo> <n>` is pr.get), and the fields that it selects: "" for a call
// of something else, or one that selects nothing.
func commandRead(ops map[string]pageapi.Operation, call string) (name, sel string) {
	m := selectArg.FindStringSubmatch(call)
	if m == nil {
		return "", ""
	}
	var words []string
	for _, w := range strings.Fields(call) {
		if !commandWord.MatchString(w) {
			break
		}
		words = append(words, w)
	}
	for n := len(words); n > 0; n-- {
		if op, ok := ops[strings.Join(words[:n], ".")]; ok && op.Kind == pageapi.Read {
			return op.Name, m[1]
		}
	}
	return "", ""
}

func checkCLIRead(ops map[string]pageapi.Operation, name, args, sel string) []string {
	op, ok := ops[name]
	if !ok {
		return []string{fmt.Sprintf("no operation %q", name)}
	}
	var out []string
	if args != "" {
		var given map[string]any
		if err := json.Unmarshal([]byte(args), &given); err != nil {
			return []string{fmt.Sprintf("%s: --args %s is no JSON object", name, args)}
		}
		out = append(out, wrongArgs(op, "{"+strings.Join(slices.Sorted(maps.Keys(given)), ",")+"}")...)
	}
	paths := op.Paths()
	for _, p := range strings.Split(sel, ",") {
		if p != "" && !slices.Contains(paths, p) {
			out = append(out, fmt.Sprintf("%s has no field %q", name, p))
		}
	}
	return out
}

func wrongKind(op pageapi.Operation, how string) string {
	switch {
	case how == "invoke" && op.Kind == pageapi.Read:
		return fmt.Sprintf("%s is a read: read or watch it", op.Name)
	case how != "invoke" && op.Kind != pageapi.Read:
		return fmt.Sprintf("%s is an %s, not a read", op.Name, op.Kind)
	case (how == "watch" || how == "useResource") && !op.Watch:
		return fmt.Sprintf("%s cannot be watched", op.Name)
	}
	return ""
}

var (
	objectKey  = regexp.MustCompile(`^([A-Za-z_]\w*)\s*(?::|$)`)
	quotedPath = regexp.MustCompile(`"([^"]+)"`)
	selectList = regexp.MustCompile(`\bselect:\s*\[([^\]]*)\]`)
	bareSignal = regexp.MustCompile(`^[\w.]*[sS]ignal$`)
)

// wrongArgs checks the keys of an object literal; a variable or a spread is not read.
func wrongArgs(op pageapi.Operation, arg string) []string {
	if !strings.HasPrefix(arg, "{") || !strings.HasSuffix(arg, "}") {
		return nil
	}
	takes := map[string]bool{}
	for _, f := range slices.Concat(op.CallerArgs(), op.OutsideArgs()) {
		takes[f.Name] = true
	}
	var out []string
	for _, part := range splitTop(arg[1 : len(arg)-1]) {
		k := objectKey.FindStringSubmatch(part)
		if k == nil || takes[k[1]] {
			continue
		}
		out = append(out, fmt.Sprintf("%s takes no argument %q", op.Name, k[1]))
	}
	return out
}

// wrongFields checks the fields a call selects in its options.
func wrongFields(op pageapi.Operation, arg string) []string {
	m := selectList.FindStringSubmatch(arg)
	if m == nil {
		return nil
	}
	paths := op.Paths()
	var out []string
	for _, p := range quotedPath.FindAllStringSubmatch(m[1], -1) {
		if !slices.Contains(paths, p[1]) {
			out = append(out, fmt.Sprintf("%s has no field %q", op.Name, p[1]))
		}
	}
	return out
}

// callArgs are the arguments of a call whose text starts after its "(", split where the
// commas are not inside brackets or quotes; trimmed, and those after the closing ")" left out.
func callArgs(text string) []string {
	depth := 0
	for i, r := range text {
		switch r {
		case '(', '{', '[':
			depth++
		case ')', '}', ']':
			if depth == 0 {
				return splitTop(text[:i])
			}
			depth--
		}
	}
	return nil
}

// splitTop splits at the commas outside brackets and quotes.
func splitTop(text string) []string {
	var out []string
	depth, start := 0, 0
	var quote rune
	for i, r := range text {
		switch {
		case quote != 0:
			if r == quote {
				quote = 0
			}
		case r == '"' || r == '\'' || r == '`':
			quote = r
		case r == '(' || r == '{' || r == '[':
			depth++
		case r == ')' || r == '}' || r == ']':
			depth--
		case r == ',' && depth == 0:
			out = append(out, strings.TrimSpace(text[start:i]))
			start = i + 1
		}
	}
	if last := strings.TrimSpace(text[start:]); last != "" {
		out = append(out, last)
	}
	return out
}

// goDeclarations are the exported names of the packages a backend imports, by package.
func goDeclarations(t *testing.T) map[string]map[string]bool {
	t.Helper()
	out := map[string]map[string]bool{}
	for pkg, dir := range map[string]string{"pageapi": "../../pluginsdk/pageapi", "pluginsdk": "../../pluginsdk"} {
		names := map[string]bool{}
		paths, err := filepath.Glob(filepath.Join(dir, "*.go"))
		if err != nil {
			t.Fatal(err)
		}
		for _, path := range paths {
			if strings.HasSuffix(path, "_test.go") {
				continue
			}
			f, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
			if err != nil {
				t.Fatal(err)
			}
			for _, d := range f.Decls {
				switch d := d.(type) {
				case *ast.FuncDecl:
					if d.Recv == nil {
						names[d.Name.Name] = ast.IsExported(d.Name.Name)
					}
				case *ast.GenDecl:
					for _, spec := range d.Specs {
						switch spec := spec.(type) {
						case *ast.TypeSpec:
							names[spec.Name.Name] = ast.IsExported(spec.Name.Name)
						case *ast.ValueSpec:
							for _, n := range spec.Names {
								names[n.Name] = ast.IsExported(n.Name)
							}
						}
					}
				}
			}
		}
		maps.DeleteFunc(names, func(_ string, exported bool) bool { return !exported })
		if len(names) < 50 {
			t.Fatalf("%s has %d names: the parse changed", pkg, len(names))
		}
		out[pkg] = names
	}
	return out
}

var goName = regexp.MustCompile(`\b(pageapi|pluginsdk)\.([A-Z]\w*)`)

func checkGoNames(decls map[string]map[string]bool, text string) []string {
	var out []string
	for _, m := range goName.FindAllStringSubmatch(text, -1) {
		if !decls[m[1]][m[2]] {
			out = append(out, fmt.Sprintf("%s.%s is not declared", m[1], m[2]))
		}
	}
	return out
}
