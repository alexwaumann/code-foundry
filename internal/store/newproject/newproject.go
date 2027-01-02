// Package newproject starts new projects in the projects directory (the command
// project.new), publishes git projects to GitHub (project.publish) and deletes
// projects it made (project.delete: unregister, then remove the folder).
//
// Create makes <projects>/<name>, runs the project store's InitRepository there (git init
// on init.defaultBranch, else main, and an empty "chore: initial commit") and registers the
// folder through the project store. Publish runs `gh repo create <owner>/<name> --source
// <path> --remote origin --push --<visibility>`, so the user's gh login applies, and
// refreshes the project so origin and the GitHub slug show up. Neither keeps state
// beyond the publishes in flight; the project store publishes the results.
package newproject

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/repolock"
	"github.com/alexwaumann/code-foundry/internal/store/clone"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/trash"
)

// DefaultPublishTimeout bounds one `gh repo create`, push included.
const DefaultPublishTimeout = 5 * time.Minute

// MaxNameLength is the longest project name Create accepts (GitHub's limit for
// project names).
const MaxNameLength = 100

// settleTimeout bounds registering a created project and refreshing a published one.
// Both run even when the caller went away, so the store catches up with the disk.
const settleTimeout = 30 * time.Second

// Errors. Match with errors.Is; internal/api maps them to Connect codes.
var (
	// ErrInvalidArgument: a bad name, owner or visibility.
	ErrInvalidArgument = errors.New("invalid argument")
	// ErrExists: the new project's folder already exists.
	ErrExists = errors.New("already exists")
	// ErrOutsideRoot: the projects directory resolves outside the allowed root.
	ErrOutsideRoot = errors.New("outside your home directory")
	// ErrNotFound: no such project.
	ErrNotFound = errors.New("project not found")
	// ErrFailedPrecondition: the project cannot be published (not git, has origin, a
	// publish of it is running).
	ErrFailedPrecondition = errors.New("failed precondition")
	// ErrFailed: git or gh failed; see *GhError for gh.
	ErrFailed = errors.New("failed")
)

// GhError is a failed `gh repo create`. It matches ErrFailed.
type GhError struct {
	// Tail is gh's last output lines, verbatim: what the log keeps.
	Tail string
	// Said is what the user reads: GitHub's refusal in plain words (ghSaid).
	Said string
}

func (e *GhError) Error() string { return cmp.Or(e.Said, e.Tail) }

// Is makes errors.Is(err, ErrFailed) true.
func (e *GhError) Is(target error) bool { return target == ErrFailed }

// Visibility is a GitHub repository visibility, as gh's flags spell it.
type Visibility string

// Visibilities.
const (
	Public   Visibility = "public"
	Internal Visibility = "internal"
	Private  Visibility = "private"
)

// ParseVisibility accepts public, internal and private in any case.
func ParseVisibility(s string) (Visibility, error) {
	v := Visibility(strings.ToLower(strings.TrimSpace(s)))
	switch v {
	case Public, Internal, Private:
		return v, nil
	}
	return "", fmt.Errorf("%w: visibility %q (want public, internal or private)", ErrInvalidArgument, s)
}

// PublishOptions says where to publish a project.
type PublishOptions struct {
	ProjectID string
	// Owner is the GitHub user or organization.
	Owner string
	// Name is the GitHub repository name; the project's name when empty.
	Name       string
	Visibility Visibility
}

// Service is the new-project store as API handlers see it. *Store implements it;
// newprojecttest provides a fake.
type Service interface {
	// Create starts a project named name in the projects directory and registers it.
	Create(ctx context.Context, name string) (project.Project, error)
	// Publish creates the project's GitHub repository, pushes, and returns the
	// refreshed project.
	Publish(ctx context.Context, opts PublishOptions) (project.Project, error)
	// Delete unregisters a project directly inside the projects directory and moves its
	// folder to the Trash. ErrFailedPrecondition for any other project.
	Delete(ctx context.Context, id string, opts DeleteOptions) error
}

// DeleteOptions are Delete's conditions.
type DeleteOptions struct {
	// Untouched deletes only while the folder holds nothing but what Create made: its .git, with
	// the one empty commit and nothing staged. Otherwise, or when that cannot be told, the project
	// and its folder stay (ErrFailedPrecondition). The Add Project dialog deletes a project whose
	// publish was refused without a question, so it may take away only what it made itself.
	Untouched bool
}

var _ Service = (*Store)(nil)

// Projects is what the store needs from the project store. *project.Git implements it.
type Projects interface {
	Snapshot() *project.Snapshot
	Register(ctx context.Context, path string) (project.Project, error)
	Refresh(ctx context.Context, id string) error
	Unregister(ctx context.Context, id string) error
}

// Options configures a Store.
type Options struct {
	// Root is the projects directory (paths.Projects). Created 0700 on first use.
	Root string
	// AllowedRoot is the directory every project must lie under (the resolved user
	// home). Empty skips the check (the project store still enforces it on register).
	AllowedRoot string
	// Projects registers and refreshes projects. Required.
	Projects Projects
	// Git runs git for Create; project.ExecRunner{} when nil.
	Git project.Runner
	// Gh is the gh binary; "gh" from PATH when empty.
	Gh string
	// Runner runs gh for Publish; clone.ExecRunner{} when nil.
	Runner clone.Runner
	// PublishTimeout bounds one publish; DefaultPublishTimeout when zero.
	PublishTimeout time.Duration
	// Repos makes a publish take turns with the other commands that write the
	// repository's .git/config. Defaults to Locks of the store's own.
	Repos *repolock.Locks
	// Trash moves a deleted project's folder to the Trash and says where it went; trash.Move
	// when nil, which a test may not use.
	Trash func(path string) (string, error)
	Log   *slog.Logger
}

// Store creates and publishes projects. Safe for concurrent use.
type Store struct {
	opts Options
	mu   sync.Mutex
	busy map[string]bool // project ids being published
}

// New returns a Store.
func New(opts Options) (*Store, error) {
	if opts.Root == "" || !filepath.IsAbs(opts.Root) {
		return nil, fmt.Errorf("project: root %q must be an absolute path", opts.Root)
	}
	if opts.Projects == nil {
		return nil, errors.New("newproject: Projects is required")
	}
	if opts.Git == nil {
		opts.Git = project.ExecRunner{}
	}
	if opts.Gh == "" {
		opts.Gh = "gh"
	}
	if opts.Runner == nil {
		opts.Runner = clone.ExecRunner{}
	}
	if opts.PublishTimeout <= 0 {
		opts.PublishTimeout = DefaultPublishTimeout
	}
	if opts.Repos == nil {
		opts.Repos = repolock.New()
	}
	if opts.Trash == nil {
		opts.Trash = trash.Move
	}
	if opts.Log == nil {
		opts.Log = slog.New(slog.DiscardHandler)
	}
	return &Store{opts: opts, busy: map[string]bool{}}, nil
}

// ValidateName checks a new project's name: not empty, at most MaxNameLength, not
// starting with "." (so not "." or ".."), and only letters, digits, "-", "_" and ".".
// The GUI applies the same rules as the user types.
func ValidateName(name string) error {
	switch {
	case name == "":
		return fmt.Errorf("%w: a project name is required", ErrInvalidArgument)
	case len(name) > MaxNameLength:
		return fmt.Errorf("%w: a project name has at most %d characters", ErrInvalidArgument, MaxNameLength)
	case strings.HasPrefix(name, "."):
		return fmt.Errorf("%w: a project name cannot start with \".\"", ErrInvalidArgument)
	}
	for _, r := range name {
		ok := r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' || r == '.'
		if !ok {
			return fmt.Errorf("%w: %q: a project name has only letters, digits, \"-\", \"_\" and \".\"", ErrInvalidArgument, name)
		}
	}
	return nil
}

// Destination is where Create puts a project named name. It does not validate name.
func (s *Store) Destination(name string) string { return filepath.Join(s.opts.Root, name) }

// Create implements Service. On any failure before registration the new folder is
// removed again, so a failed create leaves nothing behind.
func (s *Store) Create(ctx context.Context, name string) (project.Project, error) {
	if err := ValidateName(name); err != nil {
		return project.Project{}, err
	}
	dest := s.Destination(name)
	if _, err := os.Lstat(dest); err == nil {
		return project.Project{}, fmt.Errorf("%s %w", dest, ErrExists)
	} else if !errors.Is(err, os.ErrNotExist) {
		return project.Project{}, fmt.Errorf("check %s: %w", dest, err)
	}
	if err := os.MkdirAll(s.opts.Root, 0o700); err != nil {
		return project.Project{}, fmt.Errorf("create %s: %w", s.opts.Root, err)
	}
	if err := s.checkRoot(); err != nil {
		return project.Project{}, err
	}
	// Mkdir, not MkdirAll: of two creates racing for one name, one gets EEXIST.
	if err := os.Mkdir(dest, 0o755); err != nil {
		if errors.Is(err, os.ErrExist) {
			return project.Project{}, fmt.Errorf("%s %w", dest, ErrExists)
		}
		return project.Project{}, fmt.Errorf("create %s: %w", dest, err)
	}
	log := s.opts.Log.With("name", name, "dest", dest)
	branch, err := project.InitRepository(ctx, s.opts.Git, dest)
	if err != nil {
		if rmErr := os.RemoveAll(dest); rmErr != nil {
			log.Warn("remove failed project", "err", rmErr)
		}
		log.Warn("create failed", "err", err)
		return project.Project{}, fmt.Errorf("%w: git init in %s: %w", ErrFailed, dest, err)
	}
	log.Info("project created", "branch", branch)
	regCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), settleTimeout)
	defer cancel()
	r, err := s.opts.Projects.Register(regCtx, dest)
	if err != nil {
		return project.Project{}, fmt.Errorf("created %s but could not add it as a project: %w", dest, err)
	}
	return r, nil
}

// checkRoot refuses a projects directory that resolves outside the allowed root.
func (s *Store) checkRoot() error {
	if s.opts.AllowedRoot == "" {
		return nil
	}
	resolved, err := filepath.EvalSymlinks(s.opts.Root)
	if err != nil {
		return fmt.Errorf("resolve %s: %w", s.opts.Root, err)
	}
	if !fsx.Within(s.opts.AllowedRoot, resolved) {
		return fmt.Errorf("%w: the projects directory %s is outside %s", ErrOutsideRoot, resolved, s.opts.AllowedRoot)
	}
	return nil
}

// Publish implements Service. The project is refreshed after gh ran, failed or not: gh
// may have created the repository and added origin before a failed push.
func (s *Store) Publish(ctx context.Context, opts PublishOptions) (project.Project, error) {
	vis, err := ParseVisibility(string(opts.Visibility))
	if err != nil {
		return project.Project{}, err
	}
	r, ok := s.opts.Projects.Snapshot().Project(opts.ProjectID)
	if !ok {
		return project.Project{}, fmt.Errorf("%w: %q", ErrNotFound, opts.ProjectID)
	}
	owner, name := strings.TrimSpace(opts.Owner), strings.TrimSpace(opts.Name)
	if name == "" {
		name = r.Name
	}
	if owner == "" {
		return project.Project{}, fmt.Errorf("%w: a GitHub owner is required", ErrInvalidArgument)
	}
	slug := owner + "/" + name
	if _, err := gh.NormalizeSlug(slug); err != nil {
		return project.Project{}, fmt.Errorf("%w: %q is not a valid GitHub owner/name", ErrInvalidArgument, slug)
	}
	switch {
	case !r.Git:
		return project.Project{}, fmt.Errorf("%w: %s is not a git repository; initialize git first", ErrFailedPrecondition, r.Name)
	case slices.Contains(r.Remotes, "origin"):
		return project.Project{}, fmt.Errorf("%w: %s already has an origin remote", ErrFailedPrecondition, r.Name)
	}
	if !s.claim(r.ID) {
		return project.Project{}, refuse.Passing("%w: %s is being published", ErrFailedPrecondition, r.Name)
	}
	// gh makes the repository on GitHub, then adds origin and pushes: a caller who leaves (a
	// closed page, an interrupted CLI) must not stop it in between, so it goes on to its end.
	return detached.Run(ctx, s.opts.PublishTimeout+settleTimeout, "Publishing "+r.Name+" to "+slug, "project.list",
		func(ctx context.Context) (project.Project, error) {
			defer s.release(r.ID)
			return s.publish(ctx, r, slug, vis)
		})
}

// publish is Publish once the project is claimed: under its own limit, not its caller's.
func (s *Store) publish(ctx context.Context, r project.Project, slug string, vis Visibility) (project.Project, error) {
	log := s.opts.Log.With("project", r.ID, "slug", slug, "visibility", string(vis))
	log.Info("publish started")
	start := time.Now()
	runCtx, cancel := context.WithTimeout(ctx, s.opts.PublishTimeout)
	defer cancel()
	args := []string{"repo", "create", slug, "--source", r.Path, "--remote", "origin", "--push", "--" + string(vis)}
	// gh makes the GitHub repository, then adds origin and pushes with an upstream. When
	// .git/config is locked as it adds origin it fails with the repository made, and a
	// second try with "name already exists". It is one process, so the config is held for
	// all of it: a branch being deleted in this project waits until it is published.
	runErr := s.opts.Repos.Do(runCtx, r.Path, repolock.Config, func(ctx context.Context) error {
		return s.opts.Runner.Run(ctx, r.Path, s.opts.Gh, args, nil)
	})
	dur := time.Since(start).Round(time.Millisecond).String()

	refreshCtx, refreshCancel := context.WithTimeout(context.WithoutCancel(ctx), settleTimeout)
	defer refreshCancel()
	refreshErr := s.opts.Projects.Refresh(refreshCtx, r.ID)
	if runErr != nil {
		err := s.classify(ctx, runCtx, runErr, slug)
		if ge, ok := errors.AsType[*GhError](err); ok {
			log.Warn("publish failed", "dur", dur, "err", ge.Tail)
		} else {
			log.Warn("publish failed", "dur", dur, "err", err)
		}
		return project.Project{}, err
	}
	log.Info("published", "dur", dur)
	if refreshErr != nil {
		return project.Project{}, fmt.Errorf("published %s but could not refresh %s: %w", slug, r.Name, refreshErr)
	}
	out, ok := s.opts.Projects.Snapshot().Project(r.ID)
	if !ok {
		return project.Project{}, fmt.Errorf("%w: %s was removed while it was published", ErrNotFound, r.Name)
	}
	return out, nil
}

// Delete implements Service. Only a project whose folder is directly inside the
// projects directory (what Create makes) can be deleted; anything else, including a
// project being published, is refused (Deleting). The folder goes to the Trash first, so that
// where the Trash refuses it nothing is deleted and the project stays; then the project is
// unregistered, and should that fail the folder comes back. Nothing on GitHub is touched,
// and nothing outside the folder: the worktrees made for it stay where they are, and git
// knows them again if the user puts the folder back.
func (s *Store) Delete(ctx context.Context, id string, opts DeleteOptions) error {
	r, release, err := s.Deleting(ctx, id, opts)
	if err != nil {
		return err
	}
	defer release()
	log := s.opts.Log.With("project", r.ID, "path", r.Path)
	went, err := s.opts.Trash(r.Path)
	if err != nil {
		log.Warn("delete: the Trash refused the folder", "err", err)
		return fmt.Errorf("%w: the folder of %s could not go to the Trash, so nothing was deleted: %w", ErrFailed, r.Name, err)
	}
	if err := s.opts.Projects.Unregister(ctx, r.ID); err != nil {
		if backErr := os.Rename(went, r.Path); backErr != nil {
			log.Warn("delete: the folder stays in the Trash", "trash", went, "err", backErr)
			return fmt.Errorf("unregister %s: %w; its folder is in the Trash at %s", r.Name, err, went)
		}
		return fmt.Errorf("unregister %s: %w; its folder is back", r.Name, err)
	}
	log.Info("project deleted: its folder is in the Trash", "trash", went)
	return nil
}

// Deleting is the project id as it is now, where Delete may delete it (opts): its folder is
// directly inside the projects directory and holds no other project, and, untouched, nothing
// but what Create made. It is claimed against a publish until release, for a caller that
// deletes it itself: the daemon's removal, which keeps the folder for the delete's undo.
func (s *Store) Deleting(ctx context.Context, id string, opts DeleteOptions) (project.Project, func(), error) {
	r, ok := s.opts.Projects.Snapshot().Project(id)
	if !ok {
		return project.Project{}, nil, fmt.Errorf("%w: %q", ErrNotFound, id)
	}
	if !s.Deletable(r.Path) {
		return project.Project{}, nil, fmt.Errorf("%w: %s is not in the projects directory %s", ErrFailedPrecondition, r.Path, s.opts.Root)
	}
	if other, where := nestedIn(s.opts.Projects.Snapshot(), r); other != "" {
		return project.Project{}, nil, fmt.Errorf("%w: %s holds %s at %s; deleting its folder would delete that too", ErrFailedPrecondition, r.Name, other, where)
	}
	if !s.claim(r.ID) {
		return project.Project{}, nil, refuse.Passing("%w: %s is being published", ErrFailedPrecondition, r.Name)
	}
	release := func() { s.release(r.ID) }
	if opts.Untouched {
		if why := s.touched(ctx, r.Path); why != "" {
			release()
			s.opts.Log.Info("delete: the folder stays", "project", r.ID, "path", r.Path, "why", why)
			return project.Project{}, nil, fmt.Errorf("%w: %s %s, so it stays where it is", ErrFailedPrecondition, r.Path, why)
		}
	}
	return r, release, nil
}

// emptyTree is git's id of the tree with nothing in it, the tree of Create's commit.
const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

// touched says how the folder at dir holds more than Create made ("holds notes.md"), or why
// that cannot be told; "" when it holds only that. Strict on purpose: what it deletes goes
// without a question.
func (s *Store) touched(ctx context.Context, dir string) string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "cannot be read (" + err.Error() + ")"
	}
	repo := false
	for _, e := range entries {
		switch {
		case e.Name() == ".git":
			repo = e.IsDir()
		// The Finder writes one where it shows the folder: the user made nothing.
		case e.Name() == ".DS_Store" && e.Type().IsRegular():
		default:
			return "holds " + e.Name()
		}
	}
	if !repo {
		return "has no git repository"
	}
	git := func(args ...string) (string, bool) {
		out, err := s.opts.Git.Run(ctx, dir, args...)
		return strings.TrimSpace(string(out)), err == nil
	}
	if n, ok := git("rev-list", "--all", "--count"); !ok || n != "1" {
		return "has commits of its own"
	}
	if tree, ok := git("rev-parse", "HEAD^{tree}"); !ok || tree != emptyTree {
		return "has files in its first commit"
	}
	if staged, ok := git("ls-files", "--cached"); !ok || staged != "" {
		return "has files staged"
	}
	return ""
}

// nestedIn names another registered project, or a worktree of one, inside r's folder
// (fuzz finding git 7: a clone of <owner>/x lands in projects/<owner>, which may be a
// project made with that name), and where it is; "" when there is none.
func nestedIn(snap *project.Snapshot, r project.Project) (what, path string) {
	root := filepath.Clean(r.Path)
	for _, p := range snap.Projects {
		if p.ID == r.ID {
			continue
		}
		if fsx.Within(root, filepath.Clean(p.Path)) {
			return "project " + p.Name, p.Path
		}
		for _, w := range p.Worktrees {
			if fsx.Within(root, filepath.Clean(w.Path)) {
				return "a worktree of project " + p.Name, w.Path
			}
		}
	}
	return "", ""
}

// Deletable reports whether path is directly inside the projects directory (compared
// lexically after cleaning, like Destination builds it), so Delete would accept it.
func (s *Store) Deletable(path string) bool {
	cleaned := filepath.Clean(path)
	return cleaned != s.opts.Root && filepath.Dir(cleaned) == filepath.Clean(s.opts.Root)
}

// classify turns a runner error into one of the package errors.
func (s *Store) classify(ctx, runCtx context.Context, err error, slug string) error {
	switch {
	case ctx.Err() != nil:
		return fmt.Errorf("publish canceled: %w", ctx.Err())
	case errors.Is(runCtx.Err(), context.DeadlineExceeded):
		return fmt.Errorf("publish took longer than %s: %w", s.opts.PublishTimeout, context.DeadlineExceeded)
	}
	var ee *clone.ExitError
	if !errors.As(err, &ee) {
		return fmt.Errorf("%w: %w", ErrFailed, err)
	}
	if errors.Is(ee.Err, os.ErrNotExist) || errors.Is(ee.Err, exec.ErrNotFound) {
		return fmt.Errorf("%w: %s not found; install the GitHub CLI or set advanced.gh_path", ErrFailed, s.opts.Gh)
	}
	return &GhError{Tail: ee.Error(), Said: ghSaid(ee.Error(), slug)}
}

// graphQLPath is the mutation that gh names after a GraphQL error: " (createRepository)".
var graphQLPath = regexp.MustCompile(`\s*\([a-z][A-Za-z]*\)$`)

// ghSaid is what gh's refusal of slug says, in plain words: a name that is taken says whose it
// is, and of another the words stay GitHub's, without gh's "GraphQL: " and the mutation after
// them, which mean nothing to the user.
func ghSaid(tail, slug string) string {
	owner, name, _ := strings.Cut(slug, "/")
	lines := strings.Split(strings.TrimSpace(tail), "\n")
	for i, l := range lines {
		l = strings.TrimSpace(l)
		if strings.Contains(l, "Name already exists on this account") {
			return owner + " already has a repository named " + name
		}
		lines[i] = graphQLPath.ReplaceAllString(strings.TrimPrefix(l, "GraphQL: "), "")
	}
	return strings.Join(lines, "\n")
}

func (s *Store) claim(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy[id] {
		return false
	}
	s.busy[id] = true
	return true
}

func (s *Store) release(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.busy, id)
}
