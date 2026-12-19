package pluginskills

import (
	"cmp"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// Want is a skill of a plugin that threads are to have.
type Want struct {
	Plugin string
	Name   string
	// Files are its files by slash path in its folder (Files).
	Files map[string][]byte
}

// marker is what the PluginMarker file of a placed skill says: whose it is, and a hash of
// its files, by which Sync sees that it changed.
type marker struct {
	Plugin string `json:"plugin"`
	Hash   string `json:"hash"`
}

// Sync makes target (the shared .claude/skills folder) hold exactly the wanted skills of
// the plugins, with the files they have now, and leaves the other folders in it, the
// daemon's own skills, alone. A skill is written whole beside target and renamed into it, so
// a claude never reads half of one. A name already taken (by a skill of the daemon, the user,
// or another plugin's skill that came first) is not placed: the problems come back by plugin.
// When two plugins want one name, the plugin of that name has it, else the first by name.
func Sync(target string, want []Want) (map[string][]string, error) {
	if err := os.MkdirAll(target, 0o755); err != nil {
		return nil, fmt.Errorf("plugin skills: %w", err)
	}
	staging := filepath.Join(filepath.Dir(target), ".plugin-skills")
	if err := os.MkdirAll(staging, 0o700); err != nil {
		return nil, fmt.Errorf("plugin skills: %w", err)
	}
	defer func() { _ = os.RemoveAll(staging) }()

	want = slices.Clone(want)
	slices.SortStableFunc(want, func(a, b Want) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmpBool(a.Plugin != a.Name, b.Plugin != b.Name), cmp.Compare(a.Plugin, b.Plugin))
	})
	placed := map[string]marker{}
	ents, err := os.ReadDir(target)
	if err != nil {
		return nil, fmt.Errorf("plugin skills: %w", err)
	}
	others := map[string]bool{}
	for _, e := range ents {
		if mk, ok := readMarker(filepath.Join(target, e.Name())); ok {
			placed[e.Name()] = mk
		} else {
			others[e.Name()] = true
		}
	}

	issues := map[string][]string{}
	var errs []error
	keep := map[string]bool{}
	for _, w := range want {
		switch {
		case keep[w.Name]:
			issues[w.Plugin] = append(issues[w.Plugin], fmt.Sprintf("skills: /%s is another plugin's skill; rename the folder", w.Name))
			continue
		case others[w.Name]:
			issues[w.Plugin] = append(issues[w.Plugin], fmt.Sprintf("skills: /%s is the name of a skill that is not this plugin's; rename the folder", w.Name))
			continue
		}
		keep[w.Name] = true
		mk := marker{Plugin: w.Plugin, Hash: hash(w.Files)}
		if placed[w.Name] == mk {
			continue
		}
		if err := place(target, staging, w, mk); err != nil {
			issues[w.Plugin] = append(issues[w.Plugin], fmt.Sprintf("skills: /%s could not be put in place: %v", w.Name, err))
			errs = append(errs, err)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(placed)) {
		if !keep[name] {
			if err := remove(filepath.Join(target, name), staging); err != nil {
				errs = append(errs, err)
			}
		}
	}
	return issues, errors.Join(errs...)
}

func cmpBool(a, b bool) int {
	switch {
	case a == b:
		return 0
	case !a:
		return -1
	}
	return 1
}

// readMarker reads the marker of the skill folder dir; false when it has none: not a
// plugin's.
func readMarker(dir string) (marker, bool) {
	b, err := os.ReadFile(filepath.Join(dir, fsx.PluginSkillMarker))
	if err != nil {
		return marker{}, false
	}
	var mk marker
	if json.Unmarshal(b, &mk) != nil || mk.Plugin == "" {
		// A marker that does not read still says the folder is a plugin's: it is replaced.
		return marker{Plugin: "?"}, true
	}
	return mk, true
}

// hash is the files' digest, by path.
func hash(files map[string][]byte) string {
	h := sha256.New()
	for _, p := range slices.Sorted(maps.Keys(files)) {
		_, _ = fmt.Fprintf(h, "%s\x00%d\x00", p, len(files[p]))
		_, _ = h.Write(files[p])
	}
	return hex.EncodeToString(h.Sum(nil))
}

// place writes w in staging and renames it to target/<name>, moving what was there aside
// first.
func place(target, staging string, w Want, mk marker) error {
	dir, err := os.MkdirTemp(staging, w.Name+"-")
	if err != nil {
		return err
	}
	// The mode of the daemon's own skill folders (MkdirTemp makes it 0700).
	if err := os.Chmod(dir, 0o755); err != nil {
		return err
	}
	for p, b := range w.Files {
		f := filepath.Join(dir, filepath.FromSlash(p))
		if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(f, b, 0o644); err != nil {
			return err
		}
	}
	mb, err := json.Marshal(mk)
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, fsx.PluginSkillMarker), mb, 0o644); err != nil {
		return err
	}
	live := filepath.Join(target, w.Name)
	if err := remove(live, staging); err != nil {
		return err
	}
	return os.Rename(dir, live)
}

// remove takes the folder dir out of the skills folder at once, by a rename into staging,
// and then deletes it.
func remove(dir, staging string) error {
	var b [4]byte
	_, _ = rand.Read(b[:])
	trash := filepath.Join(staging, "old-"+hex.EncodeToString(b[:]))
	switch err := os.Rename(dir, trash); {
	case errors.Is(err, os.ErrNotExist):
		return nil
	case err != nil:
		return fmt.Errorf("plugin skills: remove %s: %w", filepath.Base(dir), err)
	}
	return os.RemoveAll(trash)
}
