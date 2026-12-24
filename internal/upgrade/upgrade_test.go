package upgrade

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/update"
)

// testHome is a home on disk. start runs steps on it as one start of a daemon does.
type testHome struct {
	t *testing.T
	paths.Paths
	log bytes.Buffer // of every start
}

func newTestHome(t *testing.T) *testHome {
	return &testHome{t: t, Paths: paths.New(t.TempDir())}
}

// oldDB is a database with today's migrations. It is made once, since they take a while.
var oldDB = sync.OnceValues(func() ([]byte, error) {
	dir, err := os.MkdirTemp("", "cf-upgrade-")
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	path := filepath.Join(dir, "db.sqlite")
	conn, err := db.Open(context.Background(), path)
	if err != nil {
		return nil, err
	}
	if err := conn.Close(); err != nil {
		return nil, err
	}
	return os.ReadFile(path)
})

// oldHome is one that a daemon has run on.
func oldHome(t *testing.T) *testHome {
	t.Helper()
	data, err := oldDB()
	if err != nil {
		t.Fatal(err)
	}
	h := newTestHome(t)
	if err := os.WriteFile(h.DB(), data, 0o600); err != nil {
		t.Fatal(err)
	}
	return h
}

func (h *testHome) start(steps ...Step) error {
	h.t.Helper()
	return h.startWith(h.t.Context(), steps...)
}

func (h *testHome) startWith(ctx context.Context, steps ...Step) error {
	h.t.Helper()
	isNew := IsNew(h.Paths)
	conn, err := db.Open(context.WithoutCancel(ctx), h.DB())
	if err != nil {
		h.t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	return run(ctx, Home{Paths: h.Paths, DB: conn, Log: slog.New(slog.NewTextHandler(&h.log, nil))}, isNew, steps)
}

func (h *testHome) write(name, text string) {
	h.t.Helper()
	path := filepath.Join(h.Home(), name)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		h.t.Fatal(err)
	}
}

// read is the file's text, "" when it is not there.
func (h *testHome) read(name string) string {
	h.t.Helper()
	data, err := os.ReadFile(filepath.Join(h.Home(), name))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		h.t.Fatal(err)
	}
	return string(data)
}

// copies are the backups kept, by their path below upgrades/backups/<step>-<random>/.
func (h *testHome) copies() []string {
	h.t.Helper()
	root := filepath.Join(h.Upgrades(), "backups")
	var out []string
	_ = filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			rel, _ := filepath.Rel(root, path)
			_, name, _ := strings.Cut(rel, string(filepath.Separator))
			out = append(out, name)
		}
		return nil
	})
	return out
}

// counted is a step that counts its runs, and fails while fails is above 0.
func counted(name string, runs, fails *int) Step {
	return Step{To: "1.0.0", Name: name, Does: "Counts", Run: func(context.Context, *Home) error {
		*runs++
		if *fails > 0 {
			*fails--
			return errors.New("no luck")
		}
		return nil
	}}
}

func TestStepsRunOnce(t *testing.T) {
	var a, b, never int
	steps := []Step{counted("a", &a, &never), counted("b", &b, &never)}
	h := oldHome(t)
	h.write("upgrades/done", "0.9.0/unknown-here\n1.0.0/a\n")
	for range 2 {
		if err := h.start(steps...); err != nil {
			t.Fatal(err)
		}
	}
	if a != 0 || b != 1 {
		t.Errorf("a ran %d times, b %d; want 0 and 1", a, b)
	}
	if got, want := h.read("upgrades/done"), "0.9.0/unknown-here\n1.0.0/a\n1.0.0/b\n"; got != want {
		t.Errorf("record %q, want %q", got, want)
	}
}

// A new home has nothing to upgrade, also at its second start, when it is not new any more.
func TestNewHome(t *testing.T) {
	var runs, never int
	h := newTestHome(t)
	for range 2 {
		if err := h.start(counted("a", &runs, &never)); err != nil {
			t.Fatal(err)
		}
	}
	if runs != 0 {
		t.Errorf("the step ran %d times", runs)
	}
}

// A failed step does not stop the start or the steps after it, and runs again at the next.
func TestFailedStep(t *testing.T) {
	var a, b, never int
	fails := 1
	steps := []Step{counted("a", &a, &fails), counted("b", &b, &never)}
	h := oldHome(t)
	if err := h.start(steps...); err != nil {
		t.Fatalf("the start failed: %v", err)
	}
	if a != 1 || b != 1 || h.read("upgrades/done") != "1.0.0/b\n" {
		t.Errorf("a ran %d times, b %d, record %q", a, b, h.read("upgrades/done"))
	}
	for _, want := range []string{"level=ERROR", "does=Counts", "no luck"} {
		if !strings.Contains(h.log.String(), want) {
			t.Errorf("the log does not say %q:\n%s", want, h.log.String())
		}
	}
	if err := h.start(steps...); err != nil {
		t.Fatal(err)
	}
	if a != 2 || b != 1 {
		t.Errorf("after the next start a ran %d times, b %d; want 2 and 1", a, b)
	}
}

func TestRequiredStepStopsTheStart(t *testing.T) {
	var a, b, never int
	fails := 1
	required := counted("a", &a, &fails)
	required.Required, required.Does = true, "Moves the pages"
	steps := []Step{required, counted("b", &b, &never)}
	h := oldHome(t)
	err := h.start(steps...)
	if err == nil || b != 0 {
		t.Fatalf("err %v, b ran %d times; want an error and none", err, b)
	}
	for _, want := range []string{"1.0.0", "Moves the pages", "no luck"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("the message does not say %q: %v", want, err)
		}
	}
	if err := h.start(steps...); err != nil || b != 1 {
		t.Errorf("the next start: err %v, b ran %d times", err, b)
	}
}

// What a failed step had backed up is as it was: files, folders, and through a link.
func TestFailurePutsFilesBack(t *testing.T) {
	changes := func(end func() error) Step {
		return Step{To: "1.0.0", Name: "changes", Does: "Changes files", Run: func(ctx context.Context, h *Home) error {
			at := func(name string) string { return filepath.Join(h.Paths.Home(), name) }
			for _, name := range []string{"linked.toml", "pages", "missing"} {
				if err := h.Backup(ctx, at(name)); err != nil {
					return err
				}
			}
			if err := errors.Join(
				os.WriteFile(at("linked.toml"), []byte("changed"), 0o600),
				os.Rename(at("pages"), at("moved")),
				os.WriteFile(at("moved/t1/a.html"), []byte("changed"), 0o600),
			); err != nil {
				return err
			}
			// A second backup does not replace the first.
			if err := h.Backup(ctx, at("linked.toml")); err != nil {
				return err
			}
			return end()
		}}
	}
	setUp := func(t *testing.T) (*testHome, string) {
		h := oldHome(t)
		h.write("pages/t1/a.html", "page")
		dotfile := filepath.Join(t.TempDir(), "dotfile.toml")
		if err := os.WriteFile(dotfile, []byte("mine"), 0o640); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(dotfile, filepath.Join(h.Home(), "linked.toml")); err != nil {
			t.Fatal(err)
		}
		return h, dotfile
	}
	ends := map[string]func() error{
		"error": func() error { return errors.New("no luck") },
		"panic": func() error { panic("no luck") },
	}
	for name, end := range ends {
		t.Run(name, func(t *testing.T) {
			h, dotfile := setUp(t)
			if err := h.start(changes(end)); err != nil {
				t.Fatal(err)
			}
			if got := h.read("pages/t1/a.html"); got != "page" {
				t.Errorf("the page is %q", got)
			}
			if got, _ := os.ReadFile(dotfile); string(got) != "mine" {
				t.Errorf("the linked file is %q", got)
			}
			if fi, err := os.Stat(dotfile); err != nil || fi.Mode().Perm() != 0o640 {
				t.Errorf("the linked file's mode: %v, %v", fi.Mode(), err)
			}
			if fi, err := os.Lstat(filepath.Join(h.Home(), "linked.toml")); err != nil || fi.Mode()&os.ModeSymlink == 0 {
				t.Errorf("the link is gone: %v", err)
			}
			if got := h.copies(); len(got) != 0 {
				t.Errorf("copies left: %v", got)
			}
			if !strings.Contains(h.log.String(), "no luck") {
				t.Errorf("the log does not say why:\n%s", h.log.String())
			}
		})
	}
	t.Run("a daemon that is told to stop", func(t *testing.T) {
		h, _ := setUp(t)
		ctx, cancel := context.WithCancel(t.Context())
		err := h.startWith(ctx, changes(func() error { cancel(); return ctx.Err() }))
		if !errors.Is(err, context.Canceled) || h.read("pages/t1/a.html") != "page" {
			t.Errorf("err %v, the page is %q", err, h.read("pages/t1/a.html"))
		}
	})
	t.Run("success keeps the copies", func(t *testing.T) {
		h, dotfile := setUp(t)
		if err := h.start(changes(func() error { return nil })); err != nil {
			t.Fatal(err)
		}
		if got, _ := os.ReadFile(dotfile); string(got) != "changed" {
			t.Errorf("the linked file is %q", got)
		}
		if got, want := h.copies(), []string{"linked.toml", "pages/t1/a.html"}; !slices.Equal(got, want) {
			t.Errorf("copies %v, want %v", got, want)
		}
	})
}

// Not Required, but what it changed cannot be put back: the stores must not see that.
func TestStartStopsWhenFilesCannotBePutBack(t *testing.T) {
	h := oldHome(t)
	h.write("pages/a.html", "page")
	err := h.start(Step{To: "1.0.0", Name: "a", Does: "Changes files", Run: func(ctx context.Context, h *Home) error {
		if err := h.Backup(ctx, h.Paths.PagesLink()); err != nil {
			return err
		}
		if err := os.RemoveAll(filepath.Join(h.Paths.Upgrades(), "backups")); err != nil {
			return err
		}
		return errors.New("no luck")
	}})
	if !errors.Is(err, errNotPutBack) || !strings.Contains(err.Error(), h.PagesLink()) {
		t.Errorf("err %v; want one that names the folder", err)
	}
}

func TestBackupStaysInTheHome(t *testing.T) {
	h := &Home{Paths: paths.New(t.TempDir()), Log: slog.New(slog.DiscardHandler)}
	for _, path := range []string{t.TempDir(), h.Paths.Home()} {
		if err := h.Backup(t.Context(), path); err == nil {
			t.Errorf("backed up %s", path)
		}
	}
}

const envKilled = "CF_TEST_UPGRADE_KILLED"

// moveTwo moves two files, each looking whether it is moved already, and calls between after the
// first.
func moveTwo(between func()) Step {
	return Step{To: "1.0.0", Name: "move", Does: "Moves two files", Run: func(ctx context.Context, h *Home) error {
		for i, name := range []string{"one", "two"} {
			from := filepath.Join(h.Paths.Home(), "old-"+name)
			if err := h.Backup(ctx, from); err != nil {
				return err
			}
			if err := os.Rename(from, filepath.Join(h.Paths.Home(), "new-"+name)); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
			if i == 0 {
				between()
			}
		}
		return nil
	}}
}

// The daemon of an update is killed half way through a step, for real: a process of its own ends
// there without any cleanup. The next start finishes the step.
func TestKilledHalfWay(t *testing.T) {
	if home := os.Getenv(envKilled); home != "" {
		h := &testHome{t: t, Paths: paths.New(home)}
		_ = h.start(moveTwo(func() { os.Exit(7) }))
		return
	}
	h := oldHome(t)
	h.write("old-one", "1")
	h.write("old-two", "2")
	cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestKilledHalfWay$")
	cmd.Env = append(os.Environ(), envKilled+"="+h.Home())
	out, err := cmd.CombinedOutput()
	if exit := (*exec.ExitError)(nil); !errors.As(err, &exit) || exit.ExitCode() != 7 {
		t.Fatalf("the killed daemon: %v\n%s", err, out)
	}
	if h.read("new-one") != "1" || h.read("old-two") != "2" || h.read("upgrades/done") != "" {
		t.Fatal("it was not killed half way")
	}
	if err := h.start(moveTwo(func() {})); err != nil {
		t.Fatal(err)
	}
	if h.read("new-one") != "1" || h.read("new-two") != "2" || h.read("upgrades/done") != "1.0.0/move\n" {
		t.Errorf("one %q, two %q, record %q", h.read("new-one"), h.read("new-two"), h.read("upgrades/done"))
	}
}

// Without its record a home would get every step again.
func TestUnreadableRecordStopsTheStart(t *testing.T) {
	var runs, never int
	h := oldHome(t)
	h.write("upgrades/done/is-a-folder", "")
	if err := h.start(counted("a", &runs, &never)); err == nil || runs != 0 {
		t.Errorf("err %v, the step ran %d times", err, runs)
	}
}

// A home that skipped versions gets the steps of each, in order, and one that has had some of
// them gets the rest.
func TestSkippedVersions(t *testing.T) {
	var ran []string
	var steps []Step
	for _, to := range []string{"1.0.0", "1.2.0", "1.10.0"} {
		for _, name := range []string{"b", "a"} {
			steps = append(steps, Step{To: to, Name: name, Does: "Notes that it ran", Run: func(context.Context, *Home) error {
				ran = append(ran, to+"/"+name)
				return nil
			}})
		}
	}
	every := []string{"1.0.0/b", "1.0.0/a", "1.2.0/b", "1.2.0/a", "1.10.0/b", "1.10.0/a"}
	for had := range len(every) + 1 {
		ran = nil
		h := oldHome(t)
		h.write("upgrades/done", strings.Join(every[:had], "\n")+"\n")
		for range 2 {
			if err := h.start(steps...); err != nil {
				t.Fatal(err)
			}
		}
		if !slices.Equal(ran, every[had:]) {
			t.Errorf("a home that has had %v got %v, want %v", every[:had], ran, every[had:])
		}
	}
}

// Every step is in the file named after its version, the versions are in order, and each step has
// an id of its own.
func TestSteps(t *testing.T) {
	seen := map[string]bool{}
	var last update.Version
	for _, s := range all() {
		to, err := update.ParseVersion(s.To)
		if err != nil {
			t.Errorf("step %s: %v", s.id(), err)
		}
		if to.Compare(last) < 0 {
			t.Errorf("step %s runs after one to %v: the older version goes first", s.id(), last)
		}
		last = to
		file := "to_" + strings.ReplaceAll(s.To, ".", "_") + ".go"
		text, err := os.ReadFile(file)
		if err != nil {
			t.Errorf("step %s: %v", s.id(), err)
			continue
		}
		if !regexp.MustCompile(`\bName:\s*"` + regexp.QuoteMeta(s.Name) + `"`).Match(text) {
			t.Errorf("step %s is not in %s", s.id(), file)
		}
		if strings.ContainsAny(s.id(), " \t\n") || s.Name == "" || s.Does == "" {
			t.Errorf("step %q: it needs a name without spaces, and a sentence on what it does", s.id())
		}
		if seen[s.id()] {
			t.Errorf("two steps are %s", s.id())
		}
		seen[s.id()] = true
	}
}
