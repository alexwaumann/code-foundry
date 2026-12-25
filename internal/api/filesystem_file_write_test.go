package api

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// file.write refuses Code Foundry's own data however its path is spelled: in another letter case
// on a disk that does not tell them apart, through the Data volume that the system's folders are
// firmlinks into, and through links in a parent folder. A checkout in it is written all the same.
func TestWriteAnywhereOwnDataByAnyName(t *testing.T) {
	root, _ := writeHome(t)
	settings := filepath.Join(root, ".code-foundry/settings.toml")
	if err := os.WriteFile(settings, []byte("mine"), 0o600); err != nil {
		t.Fatal(err)
	}
	for link, target := range map[string]string{
		"src/app/vendor": "../../.code-foundry", // relative, and named like any folder of a project
		"src/app/lib":    "vendor",              // a link to that link
		"src/up":         "..",                  // the home, one folder up
	} {
		if err := os.Symlink(target, filepath.Join(root, link)); err != nil {
			t.Fatal(err)
		}
	}
	at := func(rel string) string { return filepath.Join(root, rel) }
	refused := []string{
		at("src/app/vendor/settings.toml"),
		at("src/app/lib/settings.toml"),
		at("src/app/lib/new.txt"),
		at("src/up/.code-foundry/settings.toml"),
		at("src/up/src/app/vendor/daemon.token"),
	}
	allowed := []string{at("src/app/vendor/worktrees/app/wt/new.txt")}
	if _, err := os.Stat(at(".CODE-FOUNDRY/SETTINGS.TOML")); err == nil {
		refused = append(refused, at(".Code-Foundry/settings.toml"), at(".CODE-FOUNDRY/SETTINGS.TOML"), at(".Code-Foundry/new.txt"), at("src/app/VENDOR/Settings.toml"))
		allowed = append(allowed, at(".Code-Foundry/worktrees/app/wt/case.txt"))
	} else {
		t.Log("this disk tells the cases apart: no other case to try")
	}
	data := filepath.Join("/System/Volumes/Data", root)
	if same(t, data, root) {
		refused = append(refused, filepath.Join(data, ".code-foundry/settings.toml"), filepath.Join(data, ".code-foundry/new.txt"), filepath.Join(data, "src/app/lib/settings.toml"))
		allowed = append(allowed, filepath.Join(data, ".code-foundry/worktrees/app/wt/data.txt"))
	} else {
		t.Log("no Data volume holds this folder: no firmlink to try")
	}
	fs := NewFilesystem(root, &projectList{}, testGrants(root))
	for _, p := range refused {
		_, err := fs.WriteAnywhere(t.Context(), command.FileWrite{Path: p, Contents: []byte("x"), Create: true})
		if ce := new(connect.Error); !errors.As(err, &ce) || ce.Code() != connect.CodeInvalidArgument {
			t.Errorf("%s: %v, want Code Foundry's own data refused", p, err)
		}
	}
	if got, err := os.ReadFile(settings); err != nil || string(got) != "mine" {
		t.Errorf("settings.toml is %q, %v", got, err)
	}
	if _, err := os.Stat(at(".code-foundry/new.txt")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a new file in Code Foundry's folder: %v", err)
	}
	for _, p := range allowed {
		if got, err := fs.WriteAnywhere(t.Context(), command.FileWrite{Path: p, Contents: []byte("x"), Create: true}); err != nil || got.Conflict {
			t.Errorf("%s, a checkout: %+v, %v", p, got, err)
		}
	}
}

// same reports whether a and b are one folder.
func same(t *testing.T, a, b string) bool {
	t.Helper()
	fa, err := os.Stat(a)
	if err != nil {
		return false
	}
	fb, err := os.Stat(b)
	if err != nil {
		t.Fatal(err)
	}
	return os.SameFile(fa, fb)
}
