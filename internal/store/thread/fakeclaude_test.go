package thread

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/claudestream/fakeclaude"
)

const fakeClaudeEnv = fakeclaude.Env

// fakeClaudeBin is the fake `claude -p` (cmd/fakeclaude), built once per test run by
// TestMain. It is a separate, uninstrumented binary on purpose: under -race a process
// start costs about a second on macOS, and this package starts a few hundred.
var fakeClaudeBin string

// suiteDir is a directory for what the tests share; it goes when they end.
var suiteDir string

// fakeSpawn is what a fake claude process recorded about itself (CF_FAKE_CLAUDE_SPAWN).
type fakeSpawn = fakeclaude.Spawn

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "fakeclaude")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	fakeClaudeBin = filepath.Join(dir, "claude")
	build := exec.Command("go", "build", "-o", fakeClaudeBin, "github.com/alexwaumann/code-foundry/cmd/fakeclaude")
	build.Stderr = os.Stderr
	if err := build.Run(); err != nil {
		fmt.Fprintln(os.Stderr, "build cmd/fakeclaude:", err)
		os.Exit(2)
	}
	// The real-git tests' configuration (setup_realgit_test.go), for the whole process: a
	// test that changes the environment cannot run beside others.
	gitConfig := filepath.Join(dir, "gitconfig")
	if err := os.WriteFile(gitConfig, []byte("[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n"), 0o600); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	_ = os.Setenv("GIT_CONFIG_GLOBAL", gitConfig)
	_ = os.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	suiteDir = dir
	sideBySide()
	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

// sideBySide lets more tests than cores run at once, unless -parallel says otherwise: a
// test here mostly waits for a fake claude. Every test calls t.Parallel but those that change or
// count something of the whole process: a package variable, the environment, the open files,
// the goroutines' stacks.
func sideBySide() {
	flag.Parse()
	set := false
	flag.Visit(func(f *flag.Flag) { set = set || f.Name == "test.parallel" })
	if !set {
		_ = flag.Set("test.parallel", "8")
	}
}

func fixturePath(name string) string {
	p, _ := filepath.Abs(filepath.Join("..", "..", "claudestream", "testdata", name+".jsonl"))
	return p
}
