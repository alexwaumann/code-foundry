package project

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/refuse"
)

// Pointing a project at the folder it moved to (Locate).
//
// A project is its id, worked out once from the path it was added at and stored. After the
// user moves the folder in Finder, the id stays and only the path is wrong, so Locate changes
// the stored path and keeps the id: the threads, workspaces, actions, settings and tabs that
// name the project keep naming it. What else follows the folder is the daemon's
// (daemon/moved.go): the threads' rows, Claude's trust, the tabs' paths.
//
// Which folder is taken: the folder the project was added at must be gone (a copy still standing
// there is a second checkout, not a move); a folder it was only located at may still be there, so
// that locating again corrects a wrong pick. The new one must be inside home, not another
// project's, and the same repository. With an origin that is the same origin URL; without one,
// the last commit the store saw checked out must be in it (a move or a copy of this repository,
// not an unrelated one). A project without git takes any folder; one that has git now becomes a
// git project at the reconcile. There is no undo: the way back would name a folder that is gone.
//
// Where a located project lives now is remembered past its removal (project_moves, g.moved), as
// its id no longer says it: adding that folder again gives the id back, and its threads with it,
// as for any removed project's folder, while a project added at the folder it left gets another
// id (idForLocked), so that the old threads do not show under it.
//
// git's own links: each linked worktree's .git file names the main folder's
// .git/worktrees/<name>, which moved, so git fails in all of them until `git worktree repair`
// is run from the new folder with their paths. The app's worktrees live under its own home and
// did not move; the user's own inside the folder moved with it, and are repaired at their new
// paths. Only a worktree whose link is broken and that the new folder's repository has as its
// own is repaired (repairable), so that a wrong pick writes nothing into the user's worktrees; a
// locked or missing one is left, and the answer names each one left. A project without an origin files its new worktrees under its folder's name
// (worktreeKey): after a rename as well as a move, new ones go to another directory and the
// old ones stay where they are, which still works.

// Located is what Locate did: the project at its new folder, and the linked worktrees it left as
// they were.
type Located struct {
	Project Project
	Left    []LeftWorktree
}

// LeftWorktree is a linked worktree that Locate did not repair, and why.
type LeftWorktree struct {
	Path string
	Why  string
}

// Locatable implements Registry.
func (g *Git) Locatable(id string) error {
	st := g.project(id)
	if st == nil {
		return nil
	}
	return g.stillThere(id, st.meta.Load())
}

// stillThere refuses to move project id while the folder it was added at is still there. One it
// was located at may still be there: that was a wrong pick, which is located again.
func (g *Git) stillThere(id string, prev *projectMeta) error {
	g.mu.RLock()
	_, located := g.moved[id]
	g.mu.RUnlock()
	if _, err := os.Stat(prev.Path); !errors.Is(err, fs.ErrNotExist) && !located {
		return fmt.Errorf("%w: %s's folder is still there (%s); a project follows its folder only once it is gone from there",
			ErrFailedPrecondition, prev.Name, prev.Path)
	}
	return nil
}

// Locate implements Registry.
func (g *Git) Locate(ctx context.Context, id, path string) (Located, error) {
	left, err := g.locate(ctx, id, path)
	if err != nil {
		return Located{}, err
	}
	g.follow(ctx, id) // before the refresh, which the caller may cut off (moved_follow.go)
	if err := g.refresh(ctx, id); err != nil {
		return Located{}, err
	}
	r, ok := g.Snapshot().Project(id)
	if !ok { // removed once the move was stored: the move stands, and the removal's undo has it
		return Located{}, refuse.Gone("%w: project %s was removed once it was located", ErrNotFound, id)
	}
	return Located{Project: r, Left: left}, nil
}

// locate checks path and stores it as project id's folder, without waiting for the reconcile.
func (g *Git) locate(ctx context.Context, id, path string) ([]LeftWorktree, error) {
	// One write at a time, so a rename or an include change cannot store the meta a move replaced,
	// and a removal (Unregister) is whole before it or after it.
	g.renameMu.Lock()
	defer g.renameMu.Unlock()
	st := g.project(id)
	if st == nil {
		return nil, refuse.Gone("%w: no project %q: it was removed", ErrNotFound, id)
	}
	prev := st.meta.Load()
	if path == "" {
		return nil, fmt.Errorf("%w: the folder %s moved to is required", ErrInvalidArgument, prev.Name)
	}
	dir, err := resolveDir(path)
	if err != nil {
		return nil, err
	}
	if !fsx.Within(g.root, dir) {
		return nil, outsideRoot(path)
	}
	mainPath, isGit, err := g.projectRoot(ctx, path, dir)
	if err != nil {
		return nil, err
	}
	if !fsx.Within(g.root, mainPath) {
		return nil, outsideRoot(mainPath)
	}
	if mainPath == prev.Path {
		return nil, fmt.Errorf("%w: %s is already in %s", ErrFailedPrecondition, prev.Name, mainPath)
	}
	if err := g.stillThere(id, prev); err != nil {
		return nil, err
	}
	snap := g.Snapshot()
	for _, p := range snap.Projects {
		if p.ID != id && p.Path == mainPath {
			return nil, fmt.Errorf("%w: %s is the folder of project %s", ErrFailedPrecondition, mainPath, p.Name)
		}
	}
	cur, _ := snap.Project(id)
	if err := g.sameRepository(ctx, prev, cur, mainPath, isGit); err != nil {
		return nil, err
	}
	var left []LeftWorktree
	if isGit {
		left = g.repairWorktrees(ctx, prev.Path, mainPath, cur)
	}

	home := id == projectID(mainPath) // back in the folder its id comes from: nothing to remember
	if err := g.storeMove(ctx, id, prev.Path, mainPath, home); err != nil {
		return nil, err
	}
	g.mu.Lock()
	for other, p := range g.moved {
		if p == mainPath {
			delete(g.moved, other)
		}
	}
	if home {
		delete(g.moved, id)
	} else {
		g.moved[id] = mainPath
	}
	next := *st.meta.Load()
	next.Path, next.Git, next.Error, next.FolderGone = mainPath, isGit, "", false
	st.meta.Store(&next) // a reconcile that read the old folder drops what it read (reconcile)
	g.mu.Unlock()
	if g.catFiles != nil {
		g.catFiles.closeRepo(prev.Path)
	}
	g.compareCache.forgetProject(id)
	g.refsCache.forget(id)
	g.forgetDetails(id)
	g.log.Info("project located", "id", id, "from", prev.Path, "to", mainPath, "left", len(left))
	return left, nil
}

// sameRepository refuses a folder that is not the project's (SameRepository), with the project
// as it was before the move (prev) and as the snapshot last had it (cur: its main checkout's
// head).
func (g *Git) sameRepository(ctx context.Context, prev *projectMeta, cur Project, mainPath string, isGit bool) error {
	return g.SameRepository(ctx, repositoryOf(prev, cur), mainPath, isGit)
}

// RepositoryOf is what tells project id's repository from another, as the store has it now: a
// removal records it, so that its undo can tell the project's folder from one made since. Its
// origin has no login (withoutLogin), so that a token is not recorded with it.
func (g *Git) RepositoryOf(id string) (Repository, bool) {
	st := g.project(id)
	if st == nil {
		return Repository{}, false
	}
	cur, _ := g.Snapshot().Project(id)
	return repositoryOf(st.meta.Load(), cur), true
}

// repositoryOf is the Repository of a project's meta m, with the head of its main checkout in cur.
func repositoryOf(m *projectMeta, cur Project) Repository {
	head := ""
	for _, w := range cur.Worktrees {
		if w.IsMain {
			head = w.Head
		}
	}
	return Repository{Name: m.Name, Path: m.Path, Git: m.Git, OriginURL: withoutLogin(m.OriginURL), Head: head}
}

// Repository is what tells a project's repository from another, as Locate checks a folder
// against it: whether it had git, its origin's URL, and the commit its main checkout was last
// seen at. Name and Path are for the refusal's words.
type Repository struct {
	Name, Path string
	Git        bool
	OriginURL  string
	Head       string
}

// SameRepository refuses the folder at mainPath (a git repository when isGit) when it is not
// was's repository: for a git one a folder without git, one with another origin, or, without an
// origin, one that does not have the commit was's main checkout was last seen at. A project
// without git takes any folder, and one that never had a commit any repository. A removal's
// undo checks with it that a folder standing at the old path is still the project's.
//
// It says "another repository" only where git answered so; where git could not tell (it failed
// or timed out), the refusal may pass (refuse.Passing, couldNotCheck): a slow git is no reason
// to call the right folder another repository.
func (g *Git) SameRepository(ctx context.Context, was Repository, mainPath string, isGit bool) error {
	if !was.Git {
		return nil
	}
	if !isGit {
		return fmt.Errorf("%w: %s is not a git repository, and %s is", ErrFailedPrecondition, mainPath, was.Name)
	}
	if want := withoutLogin(strings.TrimSpace(was.OriginURL)); want != "" {
		// Without the login, which is no part of which repository it is, and never quoted.
		out, err := g.runner.Run(ctx, mainPath, "remote", "get-url", "origin")
		got := withoutLogin(strings.TrimSpace(string(out)))
		switch {
		case isNotARepository(err):
			return fmt.Errorf("%w: %s is not a git repository, and %s is", ErrFailedPrecondition, mainPath, was.Name)
		case err != nil && !gitSaid(err, 2, "no such remote"):
			return couldNotCheck(mainPath, err)
		case got == "":
			return fmt.Errorf("%w: %s has no origin, and %s's is %s", ErrFailedPrecondition, mainPath, was.Name, want)
		case got != want:
			return fmt.Errorf("%w: %s's origin is %s, and %s's is %s", ErrFailedPrecondition, mainPath, got, was.Name, want)
		}
		return nil
	}
	if was.Head == "" { // never had a commit: nothing tells it from another repository
		return nil
	}
	_, err := g.runner.Run(ctx, mainPath, "cat-file", "-e", was.Head+"^{commit}")
	switch {
	case err == nil:
		return nil
	case isNotARepository(err):
		return fmt.Errorf("%w: %s is not a git repository, and %s is", ErrFailedPrecondition, mainPath, was.Name)
	case !gitSaid(err, 128, "not a valid object name"):
		return couldNotCheck(mainPath, err)
	}
	// What was compared, so that a copy that lacks the commit can be brought up to it.
	return fmt.Errorf("%w: %s does not have commit %s, the one %s last had checked out in %s. %s has no origin, so that commit "+
		"is what tells a copy of it from another repository. If this is a copy that lacks it (a shallow clone, or one that was "+
		"not fetched since), fetch the commit into it, then locate again",
		ErrFailedPrecondition, mainPath, shortSHA(was.Head), was.Name, was.Path, was.Name)
}

// gitSaid reports whether err is git's own answer: it exited with code and said what (lower case)
// on stderr, as a missing remote (2, "no such remote") or object (128, "not a valid object name").
func gitSaid(err error, code int, what string) bool {
	var ge *GitError
	return errors.As(err, &ge) && ge.ExitCode == code && strings.Contains(strings.ToLower(ge.Stderr), what)
}

// couldNotCheck is SameRepository's refusal where git could not tell which repository the folder
// at mainPath is: it may pass. The reason is git's first line, else why it did not run or end,
// without any login in it.
func couldNotCheck(mainPath string, err error) error {
	reason := err.Error()
	if ge, ok := errors.AsType[*GitError](err); ok {
		reason = cmp.Or(strings.TrimSpace(ge.Stderr), fmt.Sprint(ge.Err), reason)
	}
	reason, _, _ = strings.Cut(strings.TrimSpace(reason), "\n")
	return refuse.Passing("%w: could not check the folder at %s: %s; try again", ErrFailedPrecondition, mainPath, withoutLogins(reason))
}

// withoutLogin is an origin's URL without the user and password that one with a scheme can carry
// (a token, in https://user:token@host/...): what SameRepository compares and quotes, as its
// refusal reaches the CLI, the window, pages and the log. The part after the last "@" is the
// host, as originPath has it.
func withoutLogin(remote string) string {
	scheme, rest, ok := strings.Cut(remote, "://")
	if !ok {
		return remote // scp-like, user@host:path: the user is no secret
	}
	return scheme + "://" + rest[strings.LastIndex(rest, "@")+1:]
}

// withoutLogins is text with the login of each URL in it taken out (withoutLogin), as git's
// words can quote an origin: "unable to access 'https://user:token@host/...'".
func withoutLogins(text string) string {
	return loginInURL.ReplaceAllString(text, "$1")
}

// loginInURL is a URL's scheme and the login after it, up to the "@" before the host.
var loginInURL = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://)[^/\s@'"]+@`)

// repairWorktrees points the project's linked worktrees back at its main folder, now at to:
// `git worktree repair` for each one that repairable takes, the others left and named. The
// worktrees are those the snapshot last listed (cur), those inside from at their place under to,
// and those to's repository lists as its own (a pick before this one may have listed another
// repository's).
func (g *Git) repairWorktrees(ctx context.Context, from, to string, cur Project) []LeftWorktree {
	seen := map[string]bool{}
	var paths []string
	add := func(p string) {
		if p != "" && p != to && !seen[p] {
			seen[p] = true
			paths = append(paths, p)
		}
	}
	for _, w := range cur.Worktrees {
		if !w.IsMain {
			add(MovedPath(w.Path, from, to))
		}
	}
	admin := filepath.Join(to, ".git", "worktrees")
	names, _ := os.ReadDir(admin)
	for _, n := range names {
		if b, err := os.ReadFile(filepath.Join(admin, n.Name(), "gitdir")); err == nil {
			add(newPlace(filepath.Dir(strings.TrimSpace(string(b))), from, to))
		}
	}
	slices.Sort(paths)
	var left []LeftWorktree
	for _, p := range paths {
		ok, why := repairable(p, to)
		if !ok {
			if why != "" {
				left = append(left, LeftWorktree{Path: p, Why: why})
			}
			continue
		}
		if out, err := g.runner.Run(ctx, to, "worktree", "repair", p); err != nil {
			msg := strings.TrimSpace(string(out))
			if msg == "" {
				msg = err.Error()
			}
			left = append(left, LeftWorktree{Path: p, Why: "git worktree repair failed: " + msg})
		}
	}
	return left
}

// newPlace is where the worktree that to's repository recorded at x is now: x when it is there,
// else its place under to when it was inside from, else the longest end of x that is a folder
// under to (a worktree that was inside the folder before an earlier, wrong pick moved the project
// elsewhere). repairable then checks that it is that worktree.
func newPlace(x, from, to string) string {
	if p := MovedPath(x, from, to); p != x || isDir(x) {
		return p
	}
	parts := strings.Split(filepath.Clean(x), string(filepath.Separator))
	for i := 1; i < len(parts); i++ {
		if p := filepath.Join(append([]string{to}, parts[i:]...)...); isDir(p) {
			return p
		}
	}
	return x
}

// repairable reports whether `git worktree repair` from to may rewrite the linked worktree at p,
// and why not. Only a worktree whose link is broken (its .git file names a folder that is gone)
// and that to's repository has as its own: an entry .git/worktrees/<name> of that name whose
// gitdir names this worktree, where it is or where it was before its folder moved. A locked
// entry is left, as git leaves it to the user. A worktree whose link works has nothing to repair
// (why is empty).
func repairable(p, to string) (bool, string) {
	if !isDir(p) {
		return false, "it is not there"
	}
	link, err := readGitFile(p)
	if err != nil {
		return false, "it has no .git file that git writes for a worktree"
	}
	if isDir(link) {
		return false, ""
	}
	name := filepath.Base(link)
	entry := filepath.Join(to, ".git", "worktrees", name)
	b, err := os.ReadFile(filepath.Join(entry, "gitdir"))
	if err != nil {
		return false, "the repository in " + to + " has no worktree " + name + ", so it is not this worktree's"
	}
	recorded := filepath.Dir(strings.TrimSpace(string(b)))
	// Before the move: the old main folder is the link's, less .git/worktrees/<name>.
	was := p
	if rel, err := filepath.Rel(to, p); err == nil && !strings.HasPrefix(rel, "..") {
		was = filepath.Join(filepath.Dir(filepath.Dir(filepath.Dir(link))), rel)
	}
	if recorded != p && recorded != was {
		return false, "the worktree " + name + " of the repository in " + to + " is " + recorded + ", not this one"
	}
	if _, err := os.Stat(filepath.Join(entry, "locked")); err == nil {
		return false, "it is locked (git worktree unlock it, then locate the project again)"
	}
	return true, ""
}

// idForLocked is the id of the project registered at mainPath and true, else a new project's
// id and false. A project that was located there and removed since gets its id back (moved), as
// a removed project's folder added again does, so that its threads come back with it. Else it is
// the hash of the path, unless another project has that id, or had it and lives elsewhere now (a
// project located away from mainPath, registered or removed: its threads name it); then it is the
// hash of the path with the first count that none has. The id is stored, so it need not be
// worked out again. g.mu is held.
func (g *Git) idForLocked(mainPath string) (string, bool) {
	for id, st := range g.projects {
		if st.meta.Load().Path == mainPath {
			return id, true
		}
	}
	for id, p := range g.moved {
		if p == mainPath && g.projects[id] == nil {
			return id, false
		}
	}
	taken := func(id string) bool {
		p, moved := g.moved[id]
		return g.projects[id] != nil || moved && p != mainPath
	}
	id := projectID(mainPath)
	for n := 1; taken(id); n++ {
		id = projectID(fmt.Sprintf("%s\x00%d", mainPath, n))
	}
	return id, false
}

// storeMove stores mainPath as project id's folder, the move from from as still to follow, and
// where it lives now unless home (its id is mainPath's hash): a project remembered at mainPath,
// which a removed one can be, is forgotten there, as this one lives there now.
func (g *Git) storeMove(ctx context.Context, id, from, mainPath string, home bool) error {
	tx, err := g.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("project: move %s to %s: %w", id, mainPath, err)
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, `UPDATE projects SET path = ? WHERE id = ?`, mainPath, id)
	if err != nil {
		return fmt.Errorf("project: move %s to %s: %w", id, mainPath, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNoProject(id)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM project_moves WHERE project_id = ? OR path = ?`, id, mainPath); err != nil {
		return fmt.Errorf("project: move %s to %s: %w", id, mainPath, err)
	}
	if !home {
		if _, err := tx.ExecContext(ctx, `INSERT INTO project_moves (project_id, path) VALUES (?, ?)`, id, mainPath); err != nil {
			return fmt.Errorf("project: move %s to %s: %w", id, mainPath, err)
		}
	}
	// Still to follow until its followers ran (moved_follow.go); an earlier move not followed yet
	// keeps its from, so that what was at it follows all the way.
	if _, err := tx.ExecContext(ctx, `INSERT INTO project_moves_following (project_id, from_path, to_path) VALUES (?, ?, ?)
		ON CONFLICT (project_id) DO UPDATE SET to_path = excluded.to_path`, id, from, mainPath); err != nil {
		return fmt.Errorf("project: move %s to %s: %w", id, mainPath, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("project: move %s to %s: %w", id, mainPath, err)
	}
	return nil
}

// loadMoved reads where each located project lives now (project_moves).
func (g *Git) loadMoved(ctx context.Context) (map[string]string, error) {
	rows, err := g.db.QueryContext(ctx, `SELECT project_id, path FROM project_moves`)
	if err != nil {
		return nil, fmt.Errorf("project: load moves: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var id, path string
		if err := rows.Scan(&id, &path); err != nil {
			return nil, fmt.Errorf("project: load moves: %w", err)
		}
		out[id] = path
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("project: load moves: %w", err)
	}
	return out, nil
}

// MovedPath is p with the folder from replaced by to when p is from or inside it, else p.
func MovedPath(p, from, to string) string {
	if p == from {
		return to
	}
	if rest, ok := strings.CutPrefix(p, from+string(filepath.Separator)); ok {
		return filepath.Join(to, rest)
	}
	return p
}
