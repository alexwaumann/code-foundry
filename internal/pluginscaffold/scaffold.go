// Package pluginscaffold starts a repository from a runnable example. The Go
// starter fetches the pinned SDK. Frontend starters include module
// declarations for the WebKit runtime and need no install or build step.
package pluginscaffold

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pagelib"
	"github.com/alexwaumann/code-foundry/plugins"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// SDKModule is the module a plugin requires.
const SDKModule = "github.com/alexwaumann/code-foundry/pluginsdk"

// DirPrefix starts a plugin repository's name: code-foundry-plugin-<name>.
const DirPrefix = "code-foundry-plugin-"

// GoTimeout bounds the go step: the first fetch of the SDK can take a minute through the
// Go proxy, and a minute and a half more when it falls back to GitHub (GoCommands).
const GoTimeout = 5 * time.Minute

// ErrInvalid marks a request refused before anything was written.
var ErrInvalid = errors.New("invalid argument")

// GoFunc runs script (shell commands joined by &&) in dir and returns its combined
// output.
type GoFunc func(ctx context.Context, dir, script string) ([]byte, error)

// Request is one plugin to scaffold.
type Request struct {
	Starter string // "minimal" (default), "pulse" or "checklist"
	// Template is the template's files at its root (fs.Sub of plugins.Minimal).
	Template fs.FS
	// Name is the plugin's name.
	Name string
	// Parent is the absolute folder the repository is made in.
	Parent string
	// Owner is the GitHub owner for the module path; "" makes a bare module path.
	Owner string
	// Pin is the SDK version to go get (skills.SDKPin).
	Pin string
	// Home is the folder Parent must be inside ("" checks nothing).
	Home string
	// Refused reports a folder that the repository may not be made in, however it is
	// spelled: Code Foundry's own (preview.Floor.KeptFromThreads). nil refuses none.
	Refused func(dir string) bool
	// Go runs the go step; nil skips it.
	Go GoFunc
}

// Result is what Scaffold made.
type Result struct {
	// Dir is the repository folder, Module its module path ("" for a frontend plugin).
	Dir    string `json:"dir"`
	Module string `json:"module,omitempty" doc:"The Go module's path. A frontend plugin has none."`
	// Files are the files written, relative to Dir.
	Files []string `json:"files"`
	// GoError is why the go step failed ("" when it ran); the files stay.
	GoError string `json:"goError,omitempty"`
	// Finish are the commands that finish the module by hand when GoError is set.
	Finish []string `json:"finish" doc:"The commands that finish the module by hand when the go step failed; empty when it ran."`
}

// Module is the module path for a plugin: github.com/<owner>/code-foundry-plugin-<name>,
// or the bare repository name without an owner.
func Module(name, owner string) string {
	if owner == "" {
		return DirPrefix + name
	}
	return "github.com/" + owner + "/" + DirPrefix + name
}

// Title is name in Title Case, hyphens as spaces: "pr-board" is "Pr Board".
func Title(name string) string {
	words := strings.Split(name, "-")
	for i, w := range words {
		if w != "" {
			words[i] = strings.ToUpper(w[:1]) + w[1:]
		}
	}
	return strings.Join(words, " ")
}

// GoCommands are the commands that make the module and fetch the SDK at pin. The fetch
// tries the Go proxy, then GitHub itself: for a commit nobody has asked the proxy for yet
// (a build minutes old) the proxy answers for the repository's root module alone, and go
// get fails with "does not contain package …/pluginsdk" until the proxy has the nested
// one.
func GoCommands(module, pin string) []string {
	get := "go get " + SDKModule + "@" + pin
	return []string{"go mod init " + module, get + " || GOPROXY=direct " + get, "go mod tidy"}
}

// goScript is cmds as one shell line that stops at the first to fail; each is grouped,
// since one may hold an || of its own.
func goScript(cmds []string) string {
	parts := make([]string, len(cmds))
	for i, c := range cmds {
		parts[i] = "{ " + c + "; }"
	}
	return strings.Join(parts, " && ")
}

// Scaffold makes <Parent>/code-foundry-plugin-<Name> from the template, then runs the go
// step. It refuses a bad name, a folder outside Home and a target that is not empty
// before it writes anything. A failed go step keeps the files and is reported in
// Result.GoError, not as an error.
func Scaffold(ctx context.Context, req Request) (Result, error) {
	starter := cmp.Or(req.Starter, "minimal")
	frontend := starter != "minimal"
	if frontend && req.Owner != "" {
		return Result{}, fmt.Errorf("%w: --owner is for Go modules", ErrInvalid)
	}
	files, err := render(req.Template, req.Name, starter)
	if err != nil {
		return Result{}, err
	}
	if frontend {
		types, dependencies, err := pagelib.PluginTypes()
		if err != nil {
			return Result{}, fmt.Errorf("plugin SDK declarations: %w", err)
		}
		files = append(files, file{"package.json", dependencies}, file{"sdk.d.ts", types})
	}
	if !filepath.IsAbs(req.Parent) {
		return Result{}, fmt.Errorf("%w: %q is not an absolute path", ErrInvalid, req.Parent)
	}
	if req.Owner != "" && !ownerOK(req.Owner) {
		return Result{}, fmt.Errorf("%w: owner %q is not a GitHub user or organization name", ErrInvalid, req.Owner)
	}
	dir := filepath.Join(filepath.Clean(req.Parent), DirPrefix+req.Name)
	real, err := resolve(dir)
	if err != nil {
		return Result{}, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	if req.Home != "" && !fsx.Within(req.Home, real) {
		return Result{}, fmt.Errorf("%w: %s is outside your home directory", ErrInvalid, real)
	}
	if refused(req.Refused, dir, real) {
		return Result{}, fmt.Errorf("%w: %s is in Code Foundry's own folder: choose a folder of your own", ErrInvalid, dir)
	}
	created, err := prepare(dir)
	if err != nil {
		return Result{}, err
	}
	root, err := openMade(dir, created, req.Refused)
	if err != nil {
		return Result{}, err
	}
	defer func() { _ = root.Close() }()
	res := Result{Dir: dir, Module: Module(req.Name, req.Owner), Files: []string{}, Finish: []string{}}
	for _, f := range files {
		if err := write(root, f); err != nil {
			undo(root, dir, created)
			return Result{}, err
		}
		res.Files = append(res.Files, f.path)
	}
	if frontend {
		res.Module = ""
		return res, nil
	}
	if req.Go == nil {
		return res, nil
	}
	cmds := GoCommands(res.Module, req.Pin)
	gctx, cancel := context.WithTimeout(ctx, GoTimeout)
	defer cancel()
	if out, err := req.Go(gctx, dir, goScript(cmds)); err != nil {
		// Start the module over by hand: a second go mod init refuses an existing go.mod.
		_ = os.Remove(filepath.Join(dir, "go.mod"))
		_ = os.Remove(filepath.Join(dir, "go.sum"))
		res.GoError = goError(err, out)
		res.Finish = cmds
	}
	return res, nil
}

// refused reports whether is refuses one of dirs.
func refused(is func(string) bool, dirs ...string) bool {
	return is != nil && slices.ContainsFunc(dirs, is)
}

// Scaffolder is the daemon's Scaffold: the embedded template, the user's home and this
// build's SDK pin.
type Scaffolder struct {
	// Template is the template's files (nil: the minimal example, plugins.Minimal).
	Template fs.FS
	Home     string
	Refused  func(dir string) bool
	Pin      string
	Go       GoFunc
}

// New scaffolds plugin name in parent (Home when "") with owner's module path (see Scaffold).
func (s Scaffolder) New(ctx context.Context, name, parent, owner, starter string) (Result, error) {
	parent = cmp.Or(parent, s.Home)
	switch starter {
	case "pulse", "checklist":
		tmpl, err := fs.Sub(plugins.Frontend, "examples/"+starter)
		if err != nil {
			return Result{}, fmt.Errorf("pluginscaffold: %w", err)
		}
		return Scaffold(ctx, Request{Template: tmpl, Name: name, Parent: parent, Home: s.Home, Refused: s.Refused, Owner: owner, Starter: starter})
	case "", "minimal":
	default:
		return Result{}, fmt.Errorf("%w: unknown plugin template %q", ErrInvalid, starter)
	}
	tmpl := s.Template
	if tmpl == nil {
		sub, err := fs.Sub(plugins.Minimal, plugins.MinimalRoot)
		if err != nil {
			return Result{}, fmt.Errorf("pluginscaffold: %w", err)
		}
		tmpl = sub
	}
	return Scaffold(ctx, Request{Template: tmpl, Name: name, Parent: parent, Owner: owner, Pin: s.Pin, Home: s.Home, Refused: s.Refused, Go: s.Go})
}

// ShellGo is the daemon's go step: $SHELL -lc script in dir, so go is found on the
// user's login PATH. It runs in its own process group, which the context's end kills
// whole: killing only the shell leaves go holding the output pipe until it finishes.
func ShellGo(ctx context.Context, dir, script string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, cmp.Or(os.Getenv("SHELL"), "/bin/zsh"), "-lc", script)
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return out, fmt.Errorf("timed out after %s", GoTimeout)
	}
	return out, err
}

// file is one template file to write.
type file struct {
	path string // slash-separated, relative to the repository
	data []byte
}

// render reads the template with the name filled in, and checks the name with the
// SDK's rules on the manifest it makes.
func render(tmpl fs.FS, name, starter string) ([]file, error) {
	names := strings.NewReplacer(Title(starter), Title(name), starter, name)
	var files []file
	err := fs.WalkDir(tmpl, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(tmpl, p)
		if err != nil {
			return err
		}
		b = []byte(names.Replace(string(b)))
		files = append(files, file{p, b})
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("pluginscaffold: template: %w", err)
	}
	var manifest []byte
	for _, f := range files {
		if f.path == pluginsdk.ManifestFile {
			manifest = f.data
		}
	}
	if manifest == nil {
		return nil, fmt.Errorf("pluginscaffold: template has no %s", pluginsdk.ManifestFile)
	}
	if _, _, err := pluginsdk.LoadManifest(manifest); err != nil {
		return nil, fmt.Errorf("%w: plugin name %q: %v", ErrInvalid, name, err)
	}
	return files, nil
}

// ownerOK reports whether owner can be a GitHub login: letters, digits and single
// hyphens, not at either end.
func ownerOK(owner string) bool {
	if len(owner) > 39 || strings.HasPrefix(owner, "-") || strings.HasSuffix(owner, "-") || strings.Contains(owner, "--") {
		return false
	}
	for _, r := range owner {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-') {
			return false
		}
	}
	return owner != ""
}

// resolve is p with the symlinks of its deepest existing ancestor resolved, for the
// home check on a folder that may not exist yet.
func resolve(p string) (string, error) {
	var rest []string
	for {
		real, err := filepath.EvalSymlinks(p)
		if err == nil {
			return filepath.Join(append([]string{real}, rest...)...), nil
		}
		if !errors.Is(err, fs.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(p)
		if parent == p {
			return "", err
		}
		rest = append([]string{filepath.Base(p)}, rest...)
		p = parent
	}
}

// prepare makes dir, or accepts it when it is an empty folder; created reports a new
// one.
func prepare(dir string) (created bool, err error) {
	entries, err := os.ReadDir(dir)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return false, fmt.Errorf("pluginscaffold: %w", err)
		}
		return true, nil
	case err != nil:
		return false, fmt.Errorf("%w: %v", ErrInvalid, err)
	case len(entries) > 0:
		return false, fmt.Errorf("%w: %s exists and is not empty", ErrInvalid, dir)
	}
	return false, nil
}

// openMade opens the folder prepare made or found at dir, which the files are written
// through: a link put in it leads nowhere out of it. A sandboxed thread can write where
// the folder is, so what is opened is asked about again, and has to be what dir names
// now; the thread cannot move a folder into Code Foundry's own after that.
func openMade(dir string, created bool, refusedDir func(string) bool) (*os.Root, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("pluginscaffold: %w", err)
	}
	held, err := root.Stat(".")
	named, nerr := os.Stat(dir)
	if err != nil || nerr != nil || !os.SameFile(held, named) || refused(refusedDir, dir) {
		_ = root.Close()
		if created {
			_ = os.Remove(dir) // an empty folder, or a link put there, and not what it leads to
		}
		return nil, fmt.Errorf("%w: %s changed while it was made, or is in Code Foundry's own folder: choose a folder of your own", ErrInvalid, dir)
	}
	return root, nil
}

func write(root *os.Root, f file) error {
	p := filepath.FromSlash(f.path)
	if err := root.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return fmt.Errorf("pluginscaffold: %w", err)
	}
	if err := root.WriteFile(p, f.data, 0o644); err != nil {
		return fmt.Errorf("pluginscaffold: %w", err)
	}
	return nil
}

// undo removes a partial write through root, and the folder when it made it.
func undo(root *os.Root, dir string, created bool) {
	if d, err := root.Open("."); err == nil {
		entries, _ := d.ReadDir(-1)
		_ = d.Close()
		for _, e := range entries {
			_ = root.RemoveAll(e.Name())
		}
	}
	if created {
		_ = os.Remove(dir)
	}
}

// goError is err with the end of the go step's output.
func goError(err error, out []byte) string {
	msg := err.Error()
	tail := strings.TrimSpace(string(out))
	if lines := strings.Split(tail, "\n"); len(lines) > 10 {
		tail = strings.Join(lines[len(lines)-10:], "\n")
	}
	if tail != "" {
		msg += ": " + tail
	}
	return msg
}
