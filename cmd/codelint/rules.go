package main

import (
	"go/ast"
	"slices"
	"strings"
)

// report takes a problem: where it is, what is wrong, what to write instead and why.
type report func(at ast.Node, format string, args ...any)

type rule struct {
	name  string
	check func(file, report)
}

// rules are all of them. Tests are not read: a test may join a store with what is above it,
// print, and panic.
var rules = []rule{
	{name: "store-import", check: storeImports},
	{name: "print", check: prints},
	{name: "log", check: logs},
	{name: "panic", check: panics},
	{name: "cgo", check: callsC},
	{name: "unavailable", check: unavailables},
}

// storeImports: the API and the app show what the stores have. The other way round, a store
// could not be changed or tested without them.
func storeImports(f file, r report) {
	if !within(f.dir, "internal/store") {
		return
	}
	for _, i := range f.Imports {
		name, ours := strings.CutPrefix(imported(i), module)
		if ours && (within(name, "internal/api") || within(name, "gui")) {
			r(i, "a store imports %s; publish it in the store's snapshot or as an event and let %s read that, because a store has to work without whoever shows it", name, name)
		}
	}
}

func within(dir, parent string) bool { return dir == parent || strings.HasPrefix(dir, parent+"/") }

// stderrIsLog are the packages whose stderr is a log, each with the reason.
var stderrIsLog = map[string]string{
	"pluginsdk": "it runs in a plugin's process, whose stderr the daemon keeps as the plugin's log, also when the connection that carries the log is gone",
}

// prints finds what writes to stdout or stderr: fmt.Print, print, and fmt.Fprint and Write to
// os.Stdout or os.Stderr. To hand one of the two to something is the caller's to do, and fine.
func prints(f file, r report) {
	if !f.library() {
		return
	}
	_, fmtName := f.imports("fmt")
	_, osName := f.imports("os")
	standard := func(e ast.Expr) bool {
		if _, ok := stderrIsLog[f.dir]; ok && selects(e, osName, "Stderr") {
			return false
		}
		return selects(e, osName, "Stdout", "Stderr")
	}
	eachCall(f, func(c *ast.CallExpr) {
		wrong := selects(c.Fun, fmtName, "Print", "Printf", "Println") || builtin(c.Fun, "print", "println") ||
			selects(c.Fun, fmtName, "Fprint", "Fprintf", "Fprintln") && len(c.Args) > 0 && standard(c.Args[0])
		if s, ok := c.Fun.(*ast.SelectorExpr); ok && (s.Sel.Name == "Write" || s.Sel.Name == "WriteString") {
			wrong = wrong || standard(s.X)
		}
		if wrong {
			r(c, "library code prints; log it with log/slog, or write to an io.Writer that the caller gives, because in the CLI stdout is the answer that scripts read, and in the daemon a printed line has no level to filter by")
		}
	})
}

func logs(f file, r report) {
	if i, _ := f.imports("log"); i != nil && f.library() {
		r(i, "library code imports log; use log/slog, because the daemon's log is JSON lines with a level, and log.Fatal ends the process without closing anything")
	}
}

func panics(f file, r report) {
	if !f.library() {
		return
	}
	eachCall(f, func(c *ast.CallExpr) {
		if builtin(c.Fun, "panic") {
			r(c, "library code panics; return an error, because a panic in any goroutine ends the daemon and every thread it runs")
		}
	})
}

// cgoPackages are the packages that call C, each with what it calls and from where. What C
// holds is seldom safe between goroutines, so each has one place that makes the calls.
var cgoPackages = map[string]string{
	"gui":                             "AppKit, WebKit and CoreAudio, on the main thread or the queue that the call asks for",
	"internal/dictate/cleanup/coreml": "Core ML, in the clean-up model's actor",
	"internal/dictate/whisper":        "whisper.cpp in the model's actor, and the kernel's memory pressure",
	"internal/netpath":                "Network.framework's path monitor, on a dispatch queue of its own",
	"internal/store/project":          "FSEvents, through fsevents, in the stream's goroutine",
	"internal/store/terminal":         "libghostty-vt, in the terminal's actor",
	"internal/tcc":                    "which process macOS's privacy checks hold responsible, a call without state",
	"internal/trash":                  "NSFileManager's move to the Trash, a call without state on the shared manager, which Apple makes safe from any thread",
}

// cgoLibraries are the modules that are thin bindings to C, so to import one is to call C. One
// that keeps its C to itself, like Wails, is not here.
var cgoLibraries = []string{"github.com/fsnotify/fsevents", "go.mitchellh.com/libghostty"}

func callsC(f file, r report) {
	if _, ok := cgoPackages[f.dir]; ok {
		return
	}
	for _, i := range f.Imports {
		if name := imported(i); isC(name) {
			r(i, "%s calls C (it imports %q); call it through one of the packages in cgoPackages (cmd/codelint/rules.go), or add this one there with the goroutine that makes the calls, because C state is seldom safe between goroutines and a crash in it ends the process", f.dir, name)
		}
	}
}

// namesUnavailable are the files of internal/command that name ErrUnavailable or
// pageapi.Unavailable, each with the reason.
var namesUnavailable = map[string]string{
	"internal/command/command.go": "it declares ErrUnavailable",
	"internal/command/passing.go": "Passing makes the package's refusals that may pass",
	"internal/command/absent.go":  "a command of a plugin that does not run runs once the plugin has started again",
}

// unavailables: a refusal of a command says whether it may pass, because a page and a watch ask
// again after unavailable and a script is told it may try again. Only Passing answers it.
func unavailables(f file, r report) {
	if f.dir != "internal/command" {
		return
	}
	if _, ok := namesUnavailable[f.name]; ok {
		return
	}
	const says = "a refusal names %s; return Passing(...) for one that may pass while the call stays the same (no window to ask in, a plugin that does not run), or NotApplicable(...) for one that the same call always gets (a folder without git, a caller that may not), because a page and a watch ask again after unavailable, and a script is told that it may try again (internal/command/passing.go)"
	_, pageapiName := f.imports(module + "pluginsdk/pageapi")
	// A name that follows a dot is another package's, as pageapi.Unavailable is.
	selected := map[*ast.Ident]bool{}
	ast.Inspect(f.File, func(n ast.Node) bool {
		switch e := n.(type) {
		case *ast.SelectorExpr:
			selected[e.Sel] = true
			if pageapiName != "" && selects(e, pageapiName, "Unavailable") {
				r(e, says, "pageapi.Unavailable")
			}
		case *ast.Ident:
			if e.Name == "ErrUnavailable" && !selected[e] {
				r(e, says, "ErrUnavailable")
			}
		}
		return true
	})
}

func isC(name string) bool {
	return name == "C" || slices.ContainsFunc(cgoLibraries, func(library string) bool { return within(name, library) })
}

// selects says whether e is one of the names of a package, which the file calls pkg.
func selects(e ast.Expr, pkg string, names ...string) bool {
	s, ok := e.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	x, ok := s.X.(*ast.Ident)
	return ok && x.Name == pkg && slices.Contains(names, s.Sel.Name)
}

func builtin(e ast.Expr, names ...string) bool {
	id, ok := e.(*ast.Ident)
	return ok && slices.Contains(names, id.Name)
}

func eachCall(f file, each func(*ast.CallExpr)) {
	ast.Inspect(f.File, func(n ast.Node) bool {
		if c, ok := n.(*ast.CallExpr); ok {
			each(c)
		}
		return true
	})
}
