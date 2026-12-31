//go:build cftry

package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// A try build (scripts/try) asks no real GitHub and writes nothing outside its folder: its pull
// requests are the seeds in <home>/try-github (gh.TryGitHub), and plugin secrets are kept in
// <home>/try-secrets.json instead of the Keychain, and what the user deletes goes to
// <home>/try-trash instead of their Trash.
func init() {
	tryGitHub = func(p paths.Paths) func(*gh.Options) {
		return gh.TryGitHub(filepath.Join(p.Home(), "try-github"))
	}
	trySecrets = func(p paths.Paths, service string) plugin.SecretStore {
		return trySecretFile{path: filepath.Join(p.Home(), "try-secrets.json"), service: service}
	}
	tryTrash = func(p paths.Paths) func(string) (string, error) {
		return func(path string) (string, error) {
			dir := filepath.Join(p.Home(), "try-trash")
			if err := os.MkdirAll(dir, 0o700); err != nil {
				return "", fmt.Errorf("try trash: %w", err)
			}
			to, err := os.MkdirTemp(dir, filepath.Base(path)+"-")
			if err == nil {
				to = filepath.Join(to, filepath.Base(path))
				err = os.Rename(path, to)
			}
			if err != nil {
				return "", fmt.Errorf("try trash: %w", err)
			}
			return to, nil
		}
	}
}

// trySecretFile keeps secrets in one file of the home, by service and then "<plugin>/<key>". It
// is a try's: the file is as readable as the rest of the home.
type trySecretFile struct {
	path, service string
}

var trySecretsMu sync.Mutex

func (f trySecretFile) edit(change func(map[string]string)) (map[string]string, error) {
	trySecretsMu.Lock()
	defer trySecretsMu.Unlock()
	all := map[string]map[string]string{}
	b, err := os.ReadFile(f.path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return nil, fmt.Errorf("try secrets: %w", err)
	default:
		if err := json.Unmarshal(b, &all); err != nil {
			return nil, fmt.Errorf("try secrets: %w", err)
		}
	}
	if all[f.service] == nil {
		all[f.service] = map[string]string{}
	}
	if change == nil {
		return all[f.service], nil
	}
	change(all[f.service])
	if b, err = json.Marshal(all); err == nil {
		err = os.WriteFile(f.path, b, 0o600)
	}
	if err != nil {
		return nil, fmt.Errorf("try secrets: %w", err)
	}
	return all[f.service], nil
}

func (f trySecretFile) Get(_ context.Context, plugin, key string) (string, bool, error) {
	m, err := f.edit(nil)
	v, ok := m[plugin+"/"+key]
	return v, ok, err
}

func (f trySecretFile) Set(_ context.Context, plugin, key, value string) error {
	_, err := f.edit(func(m map[string]string) { m[plugin+"/"+key] = value })
	return err
}

func (f trySecretFile) Delete(_ context.Context, plugin, key string) error {
	_, err := f.edit(func(m map[string]string) { delete(m, plugin+"/"+key) })
	return err
}
