package preview

import (
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// credentialPaths are the entries under home that hold keys, tokens or the user's
// private app data. No grant may serve them, whatever its scope.
var credentialPaths = []string{
	".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".config", ".claude", ".claude.json",
	".netrc", ".git-credentials", ".npmrc", ".pypirc", "Library",
}

// pageRefused are the entries under home that a page's file operations refuse, beside Code
// Foundry's own data: keys, and the files in which the user's tools keep their tokens. A page
// reads everything else the File tab does, more than a grant serves, as a viewer of the user's
// files is one: so these are the files themselves where a folder has others of use, such as
// the rest of ~/.config and ~/.claude. A plugin's backend and the CLI's data read go by the
// same list.
var pageRefused = []string{
	".ssh", ".gnupg", ".aws", ".azure", ".kube", ".netrc", ".git-credentials", ".npmrc", ".pypirc",
	".claude.json", // the account, and the environment of MCP servers
	".claude/.credentials.json", ".config/gh/hosts.yml", ".config/git/credentials", ".config/gcloud",
	".docker/config.json", ".cargo/credentials", ".cargo/credentials.toml", "Library/Keychains",
}

// homeMarkers are the files that make a directory a Code Foundry config home wherever it
// is: a running daemon's token, and the pages port a daemon keeps after it stops.
var homeMarkers = []string{filepath.Base(paths.New("").Token()), filepath.Base(paths.New("").PagesPort())}

// Floor is what a grant may never reach: every Code Foundry config home it can know (the
// daemon token, database, logs) outside the folders Code Foundry keeps checkouts and pages
// in, and the credential folders under home. A grant's tree may also never be home itself
// or contain any of those, so a page previewed from ~/report.html cannot read
// ~/.code-foundry/daemon.token, and a page served by a test daemon cannot read the real
// daemon's.
//
// The homes known up front are the current config home and the default one
// (~/.code-foundry). Any other, another daemon's CODE_FOUNDRY_HOME, is found by its
// markers (homeMarkers): Guarded stats them in p's ancestors, and ScopeOK also in the
// tree's direct children, every time it is asked.
//
// The temp folders (WithTemp) can be read too, and hold config homes of their own: a
// scratch daemon's lives in /tmp. So they are walked for markers as home is. A temp folder
// is never a tree itself, as it is everyone's: a file directly in one gets a grant of its
// own, and one in a folder below it that folder. For the same reason a grant there serves
// only its own tree, and a home grant nothing in a temp folder (open.go): a link planted
// beside a page reaches neither home nor the rest of temp.
type Floor struct {
	home  string
	temps []string // temp folders, as spelled and resolved (fsx.TempRoots)
	homes []string // config homes known up front
	creds []string // trees no grant may read
	// renamed are the config home's artifacts folder by its old name and its own, in each
	// spelling of the home (renamedFolder).
	renamed []renamed
}

// renamed is a folder of the config home (to) that had the name from, which is now a link to it.
type renamed struct{ from, to string }

// NewFloor returns the floor for home (resolved, fsx.HomeRoot) and the config home p.
func NewFloor(home string, p paths.Paths) Floor { return newFloor(home, p, credentialPaths) }

// PageFiles reads files for the page operations (internal/pageop): what the File tab reads
// under home and the temp folders temps (fsx.TempRoots), except pageRefused and every
// config home outside its checkouts and pages. It is the one place that says which files a
// page may read, and decides as Guarded does, by file identity too.
func PageFiles(home string, p paths.Paths, temps []string) *fsx.Reader {
	floor := newFloor(home, p, pageRefused).WithTemp(temps)
	return &fsx.Reader{Roots: floor.roots(), Refused: floor.Guarded, Sweep: floor.Sweep}
}

func newFloor(home string, p paths.Paths, creds []string) Floor {
	f := Floor{home: home, homes: []string{realPath(p.Home())}}
	for _, h := range []string{filepath.Clean(p.Home()), f.homes[0]} {
		r := renamed{filepath.Join(h, filepath.Base(p.PagesLink())), filepath.Join(h, filepath.Base(p.Artifacts()))}
		if p.Home() != "" && !slices.Contains(f.renamed, r) {
			f.renamed = append(f.renamed, r)
		}
	}
	if def := realPath(filepath.Join(home, paths.DirName)); def != f.homes[0] {
		f.homes = append(f.homes, def)
	}
	for _, c := range creds {
		f.creds = append(f.creds, filepath.Join(home, c))
	}
	return f
}

// WithTemp returns the floor with the temp folders temps (fsx.TempRoots) within reach.
func (f Floor) WithTemp(temps []string) Floor {
	f.temps = temps
	return f
}

// realPath is p with its symlinks resolved (/tmp is /private/tmp), or p cleaned when it
// does not exist yet.
func realPath(p string) string {
	if real, err := filepath.EvalSymlinks(p); err == nil {
		return real
	}
	return filepath.Clean(p)
}

// roots are the trees a grant may be in.
func (f Floor) roots() fsx.ReadRoots { return fsx.ReadRoots{Home: f.home, Temp: f.temps} }

// reaches reports whether p is under home or a temp folder: nothing outside them is served.
func (f Floor) reaches(p string) bool { return f.roots().Allows(p) }

// inTemp reports whether p is under a temp folder.
func (f Floor) inTemp(p string) bool { return f.roots().InTemp(p) }

// isTempRoot reports whether d is a temp folder, in any spelling.
func (f Floor) isTempRoot(d string) bool {
	return slices.ContainsFunc(f.temps, func(t string) bool { return fsx.Within(d, t) })
}

// checkouts are a config home's trees of the user's own work, the ones a write may reach.
func checkouts(h paths.Paths) []string { return []string{h.Worktrees(), h.Projects()} }

// readable are a config home's trees that may be read: its checkouts, the artifacts threads make
// (paths.Artifacts) by its name and by the link with its old name (paths.PagesLink), and the
// versions kept of artifacts (paths.ArtifactVersions), which are copies of files that were
// readable where they were, so that an earlier version opens as the file did.
func readable(h paths.Paths) []string {
	return append(checkouts(h), h.Artifacts(), h.PagesLink(), h.ArtifactVersions())
}

// inHome reports whether p lies in the config home root outside its open trees.
func inHome(root, p string, open func(paths.Paths) []string) bool {
	if !fsx.Within(root, p) {
		return false
	}
	for _, o := range open(paths.New(root)) {
		if fsx.Within(o, p) {
			return false
		}
	}
	return true
}

// isHome reports whether dir holds a config home's marker file.
func isHome(dir string) bool {
	for _, m := range homeMarkers {
		if _, err := os.Lstat(filepath.Join(dir, m)); err == nil {
			return true
		}
	}
	return false
}

// Guarded reports whether p (absolute, cleaned) lies in a tree no grant may read. The
// names are compared first, then file identities (guardedByIdentity): APFS folds names
// more than any string comparison here does (~/.ßh is ~/.ssh), so the names are only a
// fast path and the identities decide. A link is also asked about by the names of where it
// leads, as only these find a config home nobody named.
func (f Floor) Guarded(p string) bool {
	if f.guardedByName(p) || f.guardedByIdentity(p) {
		return true
	}
	real := realPath(p)
	return real != p && f.guardedByName(real)
}

// InConfigHome reports whether p (absolute, cleaned) lies in a config home outside its
// checkouts, the part of the floor that also holds for a write: a user may edit ~/.ssh,
// but the daemon's token and database are not theirs to edit. Pages count as the config
// home here, though a grant may read them. Like Guarded it decides by file identity. A
// hard link to a file in a config home does not count: a write replaces the name it is
// given, and the file behind the link's other names stays as it was.
//
// A checkout is what lies strictly below a tree, so p's directory is asked too: a file
// made at the name projects, which does not exist until first use, would break the
// clones that later want that folder there. A name in a config home's own directory is
// always the config home's.
func (f Floor) InConfigHome(p string) bool {
	return f.inHomeOutside(p, checkouts) || f.inHomeOutside(filepath.Dir(p), checkouts)
}

// KeptFromThreads reports whether p (absolute, cleaned) lies in a config home outside its
// checkouts and its artifacts folder: what the daemon writes at a path that a thread chose may
// not reach it (plugin new, plugin copy). A sandboxed thread writes in the artifacts folder
// itself, so it stays open, also by its old name where that leads to it; the token, the database
// and its neighbours, the settings, the plugins and the versions of artifacts do not. It decides
// as InConfigHome does, by file identity too.
func (f Floor) KeptFromThreads(p string) bool {
	return f.inHomeOutside(p, writable) || f.inHomeOutside(filepath.Dir(p), writable)
}

// writable are a config home's trees that the daemon may write in for a thread: its checkouts,
// and the artifacts folder by its name, and by its old one (paths.PagesLink) only while that
// leads to it: a link of that name to anywhere else in the home, such as its plugins, opens
// nothing. Not the versions of artifacts, which no thread is given (paths.ArtifactVersions):
// going back to a version restores what is there.
func writable(h paths.Paths) []string {
	open := append(checkouts(h), h.Artifacts())
	old, errOld := os.Stat(h.PagesLink())
	artifacts, err := os.Stat(h.Artifacts())
	if errOld == nil && err == nil && os.SameFile(old, artifacts) {
		open = append(open, h.PagesLink())
	}
	return open
}

// inHomeOutside reports whether p lies in a config home outside the trees of open, by the name
// of p, by the name of where it leads, and by file identity.
func (f Floor) inHomeOutside(p string, open func(paths.Paths) []string) bool {
	real := realPath(p)
	return f.inHomeByName(p, open) || below(f.homeGuards(open), real) || real != p && f.inHomeByName(real, open)
}

// guardedByName is Guarded on the spelling of p.
func (f Floor) guardedByName(p string) bool {
	if f.inHomeByName(p, readable) {
		return true
	}
	for _, c := range f.creds {
		if fsx.Within(c, p) {
			return true
		}
	}
	return false
}

// inHomeByName reports whether p, as spelled, lies in a config home outside its open
// trees.
func (f Floor) inHomeByName(p string, open func(paths.Paths) []string) bool {
	for _, h := range f.homes {
		if inHome(h, p, open) {
			return true
		}
	}
	// Homes nobody named: p itself or an ancestor holding a marker, up to home or just below
	// the temp folder. A marker in the temp folder itself says nothing, as anyone can put one
	// there, and it would guard every file in it.
	for d := p; f.reaches(d) && !f.isTempRoot(d); d = filepath.Dir(d) {
		if isHome(d) && inHome(d, p, open) {
			return true
		}
		if d == filepath.Dir(d) {
			break
		}
	}
	return false
}

// ScopeOK reports whether dir may be a grant's whole tree: strictly below home or a temp
// folder, not guarded, and holding nothing guarded (so not an ancestor of a config home). A home
// deeper than dir's direct children is not looked for; the route still 404s it, since
// Guarded finds it from the served path.
func (f Floor) ScopeOK(dir string) bool {
	if !f.reaches(dir) || f.Guarded(dir) {
		return false
	}
	roots := append(f.homes[:len(f.homes):len(f.homes)], f.creds...)
	roots = append(append(roots, f.home), f.temps...)
	for _, g := range roots {
		if fsx.Within(dir, g) {
			return false
		}
	}
	// The same by identity: dir, however it is spelled, is no ancestor of home, of a temp
	// folder or of a guarded tree, nor a link to one.
	if fi, err := os.Stat(dir); err == nil {
		for _, g := range roots {
			if ancestorOf(fi, g) {
				return false
			}
		}
	}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if (e.IsDir() || e.Type()&os.ModeSymlink != 0) && isHome(filepath.Join(dir, e.Name())) {
			return false
		}
	}
	return true
}

// inFolder is p with the artifacts folder's old name (paths.PagesLink), a link since 1.0.0,
// replaced by its own: a grant serves the folder itself, since one in a temp folder follows no
// link on the way (open.go).
func (f Floor) inFolder(p string) string {
	for _, r := range f.renamed {
		if rest, ok := strings.CutPrefix(p, r.from); ok && (rest == "" || rest[0] == '/') {
			return r.to + rest
		}
	}
	return p
}

// byOldName is p in the artifacts folder by the name the folder had before 1.0.0: a page grant's
// id is derived from that (derive), so a page keeps the origin it had, and what WebKit keeps for
// it, whichever of the two names it is opened by.
func (f Floor) byOldName(p string) string {
	for _, r := range f.renamed {
		if rest, ok := strings.CutPrefix(p, r.to); ok && (rest == "" || rest[0] == '/') {
			return r.from + rest
		}
	}
	return p
}
