package pluginscaffold_test

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/pluginscaffold"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/plugins"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/pack"
)

func template(t *testing.T) fs.FS {
	t.Helper()
	sub, err := fs.Sub(plugins.Minimal, plugins.MinimalRoot)
	if err != nil {
		t.Fatal(err)
	}
	return sub
}

// tempHome is a temporary folder with its symlinks resolved, as the daemon's home is.
func tempHome(t *testing.T) string {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return home
}

func TestNameAndTarget(t *testing.T) {
	home := tempHome(t)
	busy := filepath.Join(home, "busy")
	if err := os.MkdirAll(filepath.Join(busy, pluginscaffold.DirPrefix+"taken"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(busy, pluginscaffold.DirPrefix+"taken", "x"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(busy, pluginscaffold.DirPrefix+"empty"), 0o755); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	link := filepath.Join(home, "out")
	if err := os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name, plugin, parent, owner string
		wantErr                     string // "" succeeds
	}{
		{"plain", "hello", home, "", ""},
		{"hyphenated", "pr-board", home, "octo", ""},
		{"reserved", "new", home, "", "is reserved"},
		{"reserved list", "logs", home, "", "is reserved"},
		{"uppercase", "Upper", home, "", hostkit.NameRule},
		{"digit first", "2fa", home, "", hostkit.NameRule},
		{"double hyphen", "a--b", home, "", hostkit.NameRule},
		{"trailing hyphen", "ab-", home, "", hostkit.NameRule},
		{"empty", "", home, "", hostkit.NameRule},
		{"bad owner", "hello2", home, "oc/to", "owner"},
		{"relative", "hello3", "rel", "", "not an absolute path"},
		{"exists, not empty", "taken", busy, "", "is not empty"},
		{"exists, empty", "empty", busy, "", ""},
		{"missing parents", "deep", filepath.Join(home, "a", "b"), "", ""},
		{"outside home", "away", outside, "", "outside your home directory"},
		{"symlink out of home", "away2", link, "", "outside your home directory"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := pluginscaffold.Scaffold(context.Background(), pluginscaffold.Request{
				Template: template(t), Name: tt.plugin, Parent: tt.parent, Owner: tt.owner, Pin: "main", Home: home,
			})
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) || !errors.Is(err, pluginscaffold.ErrInvalid) {
					t.Fatalf("err = %v, want ErrInvalid with %q", err, tt.wantErr)
				}
				if tt.plugin != "taken" && tt.plugin != "" {
					if _, err := os.Stat(filepath.Join(tt.parent, pluginscaffold.DirPrefix+tt.plugin)); !errors.Is(err, fs.ErrNotExist) {
						t.Errorf("a refused request left %s/%s: %v", tt.parent, pluginscaffold.DirPrefix+tt.plugin, err)
					}
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if want := filepath.Join(tt.parent, pluginscaffold.DirPrefix+tt.plugin); res.Dir != want {
				t.Errorf("dir %s, want %s", res.Dir, want)
			}
			if want := pluginscaffold.Module(tt.plugin, tt.owner); res.Module != want {
				t.Errorf("module %s, want %s", res.Module, want)
			}
		})
	}
}

func TestModuleAndTitle(t *testing.T) {
	if got := pluginscaffold.Module("pr-board", "octo"); got != "github.com/octo/code-foundry-plugin-pr-board" {
		t.Errorf("Module = %s", got)
	}
	if got := pluginscaffold.Module("pr-board", ""); got != "code-foundry-plugin-pr-board" {
		t.Errorf("bare Module = %s", got)
	}
	for in, want := range map[string]string{"hello": "Hello", "pr-board": "Pr Board", "a1-b2-c": "A1 B2 C"} {
		if got := pluginscaffold.Title(in); got != want {
			t.Errorf("Title(%q) = %q, want %q", in, got, want)
		}
	}
}

// Every template file is written with the name in place of minimal, and plugin.json is
// a valid manifest of that name.
func TestFilesRenamed(t *testing.T) {
	home := tempHome(t)
	res, err := pluginscaffold.Scaffold(context.Background(), pluginscaffold.Request{
		Template: template(t), Name: "pr-board", Parent: home, Pin: "main", Home: home,
	})
	if err != nil {
		t.Fatal(err)
	}
	var want []string
	_ = fs.WalkDir(template(t), ".", func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			want = append(want, p)
		}
		return err
	})
	if !slices.Equal(res.Files, want) {
		t.Errorf("files %v, want %v", res.Files, want)
	}
	for _, f := range []string{".gitignore", ".github/workflows/ci.yml", ".github/workflows/release.yml"} {
		if !slices.Contains(res.Files, f) {
			t.Errorf("%s not written", f)
		}
	}
	for _, p := range res.Files {
		b, err := os.ReadFile(filepath.Join(res.Dir, p))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(strings.ToLower(string(b)), "minimal") {
			t.Errorf("%s still says minimal", p)
		}
	}
	b, err := os.ReadFile(filepath.Join(res.Dir, pluginsdk.ManifestFile))
	if err != nil {
		t.Fatal(err)
	}
	m, warnings, err := pluginsdk.LoadManifest(b)
	if err != nil || len(warnings) > 0 {
		t.Fatalf("plugin.json: %v %v", err, warnings)
	}
	if m.Name != "pr-board" || m.DisplayName != "Pr Board" || m.Exec[0] != "bin/pr-board" {
		t.Errorf("manifest %+v", m)
	}
}

// The go step gets the three commands in the folder; a failure keeps the files, drops
// what it made of the module and lists the commands to finish by hand.
func TestGoStep(t *testing.T) {
	tests := []struct {
		name    string
		fail    bool
		wantErr string
	}{
		{"ok", false, ""},
		{"fails", true, "exit status 1: go: no network"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			home := tempHome(t)
			var gotDir, gotScript string
			goStep := func(_ context.Context, dir, script string) ([]byte, error) {
				gotDir, gotScript = dir, script
				if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module x\n"), 0o644); err != nil {
					t.Fatal(err)
				}
				if tt.fail {
					return []byte("go: no network\n"), errors.New("exit status 1")
				}
				return nil, nil
			}
			res, err := pluginscaffold.Scaffold(context.Background(), pluginscaffold.Request{
				Template: template(t), Name: "hello", Parent: home, Owner: "octo", Pin: "v0.4.0", Home: home, Go: goStep,
			})
			if err != nil {
				t.Fatal(err)
			}
			cmds := pluginscaffold.GoCommands("github.com/octo/code-foundry-plugin-hello", "v0.4.0")
			if gotDir != res.Dir || gotScript != "{ "+strings.Join(cmds, "; } && { ")+"; }" {
				t.Errorf("go step ran %q in %s", gotScript, gotDir)
			}
			// The proxy first, then GitHub itself (a commit the proxy has not fetched yet).
			get := "go get github.com/alexwaumann/code-foundry/pluginsdk@v0.4.0"
			if want := get + " || GOPROXY=direct " + get; cmds[1] != want {
				t.Errorf("go get = %q, want %q", cmds[1], want)
			}
			if res.GoError != tt.wantErr {
				t.Errorf("GoError = %q, want %q", res.GoError, tt.wantErr)
			}
			if _, err := os.Stat(filepath.Join(res.Dir, "main.go")); err != nil {
				t.Errorf("main.go: %v", err)
			}
			_, modErr := os.Stat(filepath.Join(res.Dir, "go.mod"))
			if tt.fail {
				if !slices.Equal(res.Finish, cmds) {
					t.Errorf("Finish = %v, want %v", res.Finish, cmds)
				}
				if !errors.Is(modErr, fs.ErrNotExist) {
					t.Errorf("go.mod kept after a failed go step: %v", modErr)
				}
			} else if len(res.Finish) != 0 || modErr != nil {
				t.Errorf("Finish = %v, go.mod: %v", res.Finish, modErr)
			}
		})
	}
}

// A scaffolded plugin builds and passes its tests against this checkout's SDK.
func TestScaffoldBuilds(t *testing.T) {
	if testing.Short() {
		t.Skip("builds and tests a scaffolded plugin")
	}
	_, self, _, _ := runtime.Caller(0)
	sdk := filepath.Join(filepath.Dir(self), "..", "..", "pluginsdk")
	home := tempHome(t)
	goStep := func(ctx context.Context, dir, _ string) ([]byte, error) {
		// The real step fetches the SDK; here it is this checkout's.
		script := "go mod init github.com/octo/code-foundry-plugin-pr-board && " +
			"go mod edit -require " + pluginscaffold.SDKModule + "@v0.0.0 -replace " + pluginscaffold.SDKModule + "=" + sdk + " && " +
			"go mod tidy && go build ./... && go test ./..."
		cmd := exec.CommandContext(ctx, "sh", "-c", script)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GOFLAGS=-mod=mod", "GOWORK=off")
		return cmd.CombinedOutput()
	}
	res, err := pluginscaffold.Scaffold(context.Background(), pluginscaffold.Request{
		Template: template(t), Name: "pr-board", Parent: home, Owner: "octo", Pin: "main", Home: home, Go: goStep,
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.GoError != "" {
		t.Fatal(res.GoError)
	}
}

// A go step past its deadline ends at once, with the tools it started: a grandchild
// holding the output pipe does not keep it waiting.
func TestShellGoTimeout(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := pluginscaffold.ShellGo(ctx, t.TempDir(), "sleep 30 & sleep 30")
	if err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Errorf("err = %v, want a timeout", err)
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("returned after %s", d)
	}
}

func TestFrontendStarter(t *testing.T) {
	home := tempHome(t)
	s := pluginscaffold.Scaffolder{Home: home, Go: func(context.Context, string, string) ([]byte, error) { t.Fatal("ran Go"); return nil, nil }}
	if _, err := s.New(t.Context(), "mine", home, "ada", "pulse"); !errors.Is(err, pluginscaffold.ErrInvalid) {
		t.Fatalf("owner: %v", err)
	}
	result, err := s.New(t.Context(), "my-board", home, "", "pulse")
	if err != nil {
		t.Fatal(err)
	}
	m, err := pack.Check(result.Dir)
	if err != nil || len(m.Exec) > 0 || m.Name != "my-board" || m.DisplayName != "My Board" || result.Module != "" || !slices.Contains(result.Files, "ui/app.js") {
		t.Fatalf("starter: %+v %+v %v", result, m, err)
	}
	if len(m.Surfaces) != 2 || m.Surfaces[0].Scope != pluginsdk.ScopeGlobal || m.Surfaces[1].Scope != pluginsdk.ScopeThread || m.Surfaces[0].Entry == m.Surfaces[1].Entry {
		t.Fatalf("starter views: %+v", m.Surfaces)
	}
	for _, f := range []string{"README.md", "sdk.d.ts", "package.json", "tsconfig.json", "ui/overview.js", "ui/thread.js"} {
		if !slices.Contains(result.Files, f) {
			t.Errorf("starter missing %s", f)
		}
	}
}

func TestStandaloneStarter(t *testing.T) {
	home := tempHome(t)
	s := pluginscaffold.Scaffolder{Home: home, Go: func(context.Context, string, string) ([]byte, error) { t.Fatal("ran Go"); return nil, nil }}
	if _, err := s.New(t.Context(), "demo", home, "", "unknown"); !errors.Is(err, pluginscaffold.ErrInvalid) {
		t.Fatalf("unknown template: %v", err)
	}
	res, err := s.New(t.Context(), "release-review", home, "", "checklist")
	if err != nil {
		t.Fatal(err)
	}
	m, err := pack.Check(res.Dir)
	if err != nil || len(m.Exec) > 0 || m.DisplayName != "Release Review" || len(m.Surfaces) != 1 ||
		m.Surfaces[0].Scope != pluginsdk.ScopeGlobal {
		t.Fatalf("standalone: %+v %v", m, err)
	}
	readme, err := os.ReadFile(filepath.Join(res.Dir, "README.md"))
	if err != nil || !strings.Contains(string(readme), "plugin surface release-review review --design") {
		t.Fatalf("review instructions: %s %v", readme, err)
	}
}

// A thread chooses the folder, and the daemon writes there outside its sandbox: never in
// Code Foundry's own folder, however the path is spelled, but in its checkouts and artifacts.
func TestCodeFoundryFolderRefused(t *testing.T) {
	home := tempHome(t)
	cf := filepath.Join(home, ".code-foundry")
	artifacts := paths.New(cf).Artifacts()
	for _, d := range []string{"plugins/empty", "worktrees/app/wt", "src", filepath.Join(filepath.Base(artifacts), "s-1")} {
		if err := os.MkdirAll(filepath.Join(cf, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(cf, "daemon.token"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(home, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	for link, target := range map[string]string{
		"src/cf":                                 cf,
		"src/" + pluginscaffold.DirPrefix + "in": filepath.Join(cf, "plugins", "empty"),
	} {
		if err := os.Symlink(target, filepath.Join(home, link)); err != nil {
			t.Fatal(err)
		}
	}
	floor := preview.NewFloor(home, paths.New(cf))
	tests := []struct {
		name, plugin, parent string
		refused              bool
	}{
		{"its own folder", "a", cf, true},
		{"its plugins", "b", filepath.Join(cf, "plugins"), true},
		{"a folder below it", "c", filepath.Join(cf, "src"), true},
		{"by a link", "d", filepath.Join(home, "src", "cf"), true},
		{"by ..", "e", filepath.Join(home, "src", "..", ".code-foundry"), true},
		{"in another case", "f", filepath.Join(home, ".Code-Foundry"), true},
		{"an empty folder there, by a link", "in", filepath.Join(home, "src"), true},
		{"a thread's artifacts", "g", filepath.Join(artifacts, "s-1"), false},
		{"a worktree", "h", filepath.Join(cf, "worktrees", "app", "wt"), false},
		{"a folder of the user's", "i", filepath.Join(home, "src"), false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := pluginscaffold.Scaffold(context.Background(), pluginscaffold.Request{
				Template: template(t), Name: tt.plugin, Parent: tt.parent, Home: home, Refused: floor.KeptFromThreads,
			})
			if got := err != nil && strings.Contains(err.Error(), "Code Foundry's own folder"); got != tt.refused {
				t.Fatalf("err = %v, refused %v", err, tt.refused)
			}
			if tt.refused {
				if entries, _ := os.ReadDir(filepath.Join(cf, "plugins", "empty")); len(entries) > 0 {
					t.Error("it wrote in Code Foundry's folder")
				}
				if _, err := os.Lstat(filepath.Join(cf, pluginscaffold.DirPrefix+tt.plugin)); !errors.Is(err, fs.ErrNotExist) {
					t.Errorf("it made %s: %v", pluginscaffold.DirPrefix+tt.plugin, err)
				}
			}
		})
	}
}
