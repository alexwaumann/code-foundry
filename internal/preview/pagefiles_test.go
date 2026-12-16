package preview

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// TestPageFiles is the list of what no page reads, and what it reads although a grant does not
// serve it.
func TestPageFiles(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	at := func(rel string) string { return filepath.Join(base, rel) }
	refused := []string{
		"home/.code-foundry/daemon.token", "home/.code-foundry/db.sqlite", "home/.code-foundry/plugins/x/plugin.json",
		"home/.code-foundry/tmp/s-1/x", "home/.code-foundry/page-storage/x.json",
		"home/dev/cf/daemon.token", "home/dev/cf/db.sqlite", "tmp/scratch/daemon.token", "tmp/scratch/db.sqlite",
		"home/.ssh/id_ed25519", "home/.ssh/config.d/x/y", "home/.gnupg/private-keys-v1.d/x.key",
		"home/.aws/credentials", "home/.netrc", "home/.git-credentials", "home/.npmrc", "home/.pypirc",
		"home/.azure/msal_token_cache.json", "home/.kube/config", "home/.claude.json", "home/.claude/.credentials.json",
		"home/.config/gh/hosts.yml", "home/.config/git/credentials", "home/.config/gcloud/credentials.db",
		"home/.docker/config.json", "home/.cargo/credentials.toml", "home/Library/Keychains/login.keychain-db",
	}
	allowed := []string{
		"home/.code-foundry/worktrees/app/wt/main.go", "home/.code-foundry/projects/app/main.go", "home/.code-foundry/pages/s-1/form.html",
		"home/src/app/.ssh/fixture", "home/.claude/skills/x/SKILL.md", "home/.config/nvim/init.lua",
		"home/.config/gh/config.yml", "home/.config/git/ignore", "home/.claude/settings.json", "home/.cargo/config.toml",
		"home/Library/notes.txt", "home/.ssh-notes", "home/.zshrc", "tmp/build.log", "tmp/scratch/worktrees/app/main.go",
	}
	for _, rel := range append(append([]string{}, refused...), allowed...) {
		write(t, at(rel), "x")
	}
	for link, target := range map[string]string{
		"home/src/app/key":     "home/.ssh/id_ed25519",
		"home/src/app/keys":    "home/.ssh",
		"home/src/app/chain":   "home/src/app/keys",
		"home/src/app/foundry": "home/.code-foundry",
		"tmp/key":              "home/.aws/credentials",
		"home/src/app/gh":      "home/.config/gh",
		"home/src/app/other":   "home/dev/cf/daemon.token",
		"home/src/app/trees":   "tmp/scratch/worktrees",
	} {
		if err := os.Symlink(at(target), at(link)); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Link(at("home/.ssh/id_ed25519"), at("home/src/app/hard")); err != nil {
		t.Fatal(err)
	}
	refused = append(refused, "home/.ssh", "home/.ssh/none", "home/.code-foundry", "home/.netrc/below",
		"home/src/app/key", "home/src/app/keys", "home/src/app/keys/id_ed25519", "home/src/app/chain/id_ed25519",
		"home/src/app/foundry/daemon.token", "tmp/key", "home/src/app/hard", "home/src/app/other", "home/src/app/gh/hosts.yml")
	allowed = append(allowed, "home/src/app/gh/config.yml", "home/src/app/trees/app/main.go", "home/src/app/foundry/projects/app/main.go", "home/none", "home")

	r := PageFiles(at("home"), paths.New(at("home/.code-foundry")), []string{at("tmp")})
	each := r.CheckEach() // one for all, as a list is checked
	for _, list := range []struct {
		paths []string
		want  bool
	}{{refused, true}, {allowed, false}} {
		for _, rel := range list.paths {
			if err := each(at(rel)); errors.Is(err, fsx.ErrRefused) != list.want || (err == nil) != (r.Check(at(rel)) == nil) {
				t.Errorf("%s in a list: %v, alone: %v, want refused %v", rel, err, r.Check(at(rel)), list.want)
			}
			_, err := r.Stat(at(rel))
			if errors.Is(err, fsx.ErrRefused) != list.want || (err != nil) != list.want {
				t.Errorf("stat %s: %v, want refused %v", rel, err, list.want)
			}
			f, _, err := r.Open(at(rel))
			if f != nil {
				_ = f.Close()
			}
			if errors.Is(err, fsx.ErrRefused) != list.want || f != nil && list.want {
				t.Errorf("open %s: %v, want refused %v", rel, err, list.want)
			}
		}
	}
	// Other spellings of one folder, where the disk takes them for one.
	for _, rel := range []string{"home/.SSH/ID_ED25519", "home/.ſsh/id_ed25519", "home/.AWS/credentials"} {
		if _, err := os.Stat(at(rel)); err != nil {
			continue
		}
		if _, err := r.Stat(at(rel)); !errors.Is(err, fsx.ErrRefused) {
			t.Errorf("stat %s: %v", rel, err)
		}
	}
}
