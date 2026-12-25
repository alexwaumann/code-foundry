package api

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/fuzzy"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/ripgrep"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/textsearch"
)

// Filesystem implements codefoundryv1connect.FilesystemServiceHandler.
type Filesystem struct {
	root string
	// temp are the temp folders ReadFile and PreviewFile also read (WithTemp).
	temp     []string
	projects ProjectSnapshots
	files    *fsx.FileIndex
	engine   *ripgrep.Engine
	text     *textsearch.Searcher
	grants   *preview.Grants
	writer   *fsx.Writer
	written  func(path string) <-chan struct{} // WithWritten; nil: nobody is told
	// pagesPort is the daemon's pages listener's port; PreviewFile's URLs are on it
	// (previewURL). Zero: root-relative URLs on the preview route.
	pagesPort int
	// pages says who owns a previewed page and whether it is trusted (WithPages); nil:
	// PreviewFile leaves page unset.
	pages PageStore
	// includeAll reads the files.include_ignored setting's patterns (WithIncludeIgnored);
	// nil: none.
	includeAll func() []string
	// appSkills is the directory every thread's claude loads besides its checkout
	// (WithAppSkills); "" for none.
	appSkills string
	log       *slog.Logger
}

var _ codefoundryv1connect.FilesystemServiceHandler = (*Filesystem)(nil)

// NewFilesystem returns a FilesystemService handler that completes paths under root
// (the user's home directory, symlinks resolved; see fsx.HomeRoot), marks the
// registered projects, and lists skills (root/.claude for the user's) and
// files of their checkouts. PreviewFile mints its grants in grants, the table the
// preview route (preview.Handler) serves from, WriteFile keeps out of the config homes they
// know, and WriteAnywhere out of what of them is Code Foundry's own and no thread's.
func NewFilesystem(root string, projects ProjectSnapshots, grants *preview.Grants) *Filesystem {
	log := slog.Default().With("api", "filesystem")
	files := fsx.NewFileIndex(log)
	engine := ripgrep.NewEngine(nil)
	return &Filesystem{
		root: root, projects: projects, files: files, engine: engine, grants: grants,
		text:   textsearch.New(files, engine, log),
		writer: &fsx.Writer{Root: root, Protected: grants.ConfigHome, Own: grants.KeptFromThreads}, log: log,
	}
}

// WithAppSkills lists the skills under dir/.claude, which every thread's claude loads (the
// app's and the enabled plugins': paths.Paths.Claude), for ListSkills's include_app.
func (h *Filesystem) WithAppSkills(dir string) *Filesystem {
	h.appSkills = dir
	return h
}

// WithFileIndex uses files for SearchFiles and SearchText so the daemon can connect
// the index to the project store's FSEvents stream for cache invalidation.
func (h *Filesystem) WithFileIndex(files *fsx.FileIndex) *Filesystem {
	if files != nil {
		h.files = files
		h.text = textsearch.New(h.files, h.engine, h.log)
	}
	return h
}

// WithWritten has f told the path of every file written here, once it is on the disk and
// before the answer. What f returns is closed once the app shows what the file changed, nil if
// nothing else does.
func (h *Filesystem) WithWritten(f func(path string) <-chan struct{}) *Filesystem {
	h.written = f
	return h
}

// write is the writer's Write, and tells of it (WithWritten).
func (h *Filesystem) write(req fsx.WriteRequest) (res fsx.WriteResult, shown <-chan struct{}, err error) {
	res, err = h.writer.Write(req)
	if err == nil && !res.Conflict && h.written != nil {
		shown = h.written(res.Path)
	}
	return res, shown, err
}

// WithRipgrep makes SearchText run engine's ripgrep (the daemon's one Engine, which its
// startup check warms) over the same file lists as SearchFiles.
func (h *Filesystem) WithRipgrep(engine *ripgrep.Engine) *Filesystem {
	h.engine = engine
	h.text = textsearch.New(h.files, engine, h.log)
	return h
}

// WithPagesPort makes PreviewFile's URLs absolute on the pages listener at port (previewURL).
func (h *Filesystem) WithPagesPort(port int) *Filesystem {
	h.pagesPort = port
	return h
}

// previewURL is where the pages listener serves rel under grant: on the grant's own origin,
// http://<grant>.localhost:<port>/<rel> (preview.GrantURL), for a client that asked for it
// (PreviewFileRequest.grant_host: its App Transport Security allows *.localhost); else under
// the preview route on the listener's loopback origin, which every client loads, so a GUI
// from before grant hosts that an update left running beside this daemon still shows pages.
// Root-relative without a pages listener.
func (h *Filesystem) previewURL(grant, rel string, grantHost bool) string {
	switch {
	case h.pagesPort == 0:
		return preview.URL(grant, rel)
	case grantHost:
		return preview.GrantURL(grant, rel, h.pagesPort)
	default:
		return "http://127.0.0.1:" + strconv.Itoa(h.pagesPort) + preview.URL(grant, rel)
	}
}

// WithIncludeIgnored makes file search list the git-ignored files that all's patterns
// (the files.include_ignored setting's, read at every search) and each project's own
// include.
func (h *Filesystem) WithIncludeIgnored(all func() []string) *Filesystem {
	h.includeAll = all
	return h
}

// includes are a project's effective include patterns: the setting's, then its own.
func (h *Filesystem) includes(p project.Project) []string {
	var all []string
	if h.includeAll != nil {
		all = h.includeAll()
	}
	return fsx.MergeIncludes(all, p.IncludeIgnored)
}

// WithTemp lets ReadFile and PreviewFile read the temp folders temps (fsx.TempRoots), where
// agents write what they want shown. The preview's grants need them too
// (preview.Floor.WithTemp). Nothing else here leaves home.
func (h *Filesystem) WithTemp(temps []string) *Filesystem {
	h.temp = temps
	return h
}

// WithPages makes PreviewFile answer, with the grant, who owns the page and whether it is
// trusted.
func (h *Filesystem) WithPages(pages PageStore) *Filesystem {
	h.pages = pages
	return h
}

// pageAccess is PreviewFile's page: the page store's answer for the file at p, UNAVAILABLE
// with the reason for a file it refuses; nil without a store.
func (h *Filesystem) pageAccess(ctx context.Context, p string) *v1.PageAccess {
	if h.pages == nil {
		return nil
	}
	a, err := h.pages.Access(ctx, p)
	if err != nil {
		if ce := pageError(err); connect.CodeOf(ce) == connect.CodeInternal {
			h.log.Warn("a page's owner and trust", "path", p, "err", err)
		}
		return UnavailablePage(err)
	}
	return PageAccessProto(a)
}

// readRoots are the trees the file viewer reads.
func (h *Filesystem) readRoots() fsx.ReadRoots { return fsx.ReadRoots{Home: h.root, Temp: h.temp} }

// Route mounts the service.
func (h *Filesystem) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewFilesystemServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// ListDirectories completes a path prefix to directories under home.
func (h *Filesystem) ListDirectories(_ context.Context, req *connect.Request[v1.ListDirectoriesRequest]) (*connect.Response[v1.ListDirectoriesResponse], error) {
	// A worktree path registers its project, so it counts as added too.
	registered := map[string]bool{}
	for _, r := range h.projects.Snapshot().Projects {
		registered[r.Path] = true
		for _, w := range r.Worktrees {
			registered[w.Path] = true
		}
	}
	l := fsx.Lister{Root: h.root, Registered: func(p string) bool { return registered[p] }}
	res, err := l.List(req.Msg.GetPrefix())
	if err != nil {
		if errors.Is(err, fsx.ErrInvalidArgument) {
			return nil, connect.NewError(connect.CodeInvalidArgument, err)
		}
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	out := &v1.ListDirectoriesResponse{Completion: res.Completion, Truncated: res.Truncated}
	out.Entries = make([]*v1.DirectoryEntry, len(res.Entries))
	for i, e := range res.Entries {
		out.Entries[i] = &v1.DirectoryEntry{Path: e.Path, Name: e.Name, IsGit: e.IsGit, Registered: e.Registered}
	}
	return connect.NewResponse(out), nil
}

// ListSkills lists project skills of each source checkout, then the user's, then the app's
// and the plugins' that "/name" runs. A source
// whose project or checkout is gone is skipped (the composer may hold a stale one); a
// malformed one fails the request.
func (h *Filesystem) ListSkills(_ context.Context, req *connect.Request[v1.ListSkillsRequest]) (*connect.Response[v1.ListSkillsResponse], error) {
	out := &v1.ListSkillsResponse{}
	add := func(skills []fsx.Skill, scope v1.SkillScope, projectID string) {
		for _, s := range skills {
			out.Skills = append(out.Skills, &v1.Skill{
				Name: s.Name, Description: s.Description, Scope: scope, ProjectId: projectID, Path: s.Path,
			})
		}
	}
	for _, src := range req.Msg.GetSources() {
		c, err := h.resolve(src.GetProjectId(), src.GetPath())
		switch code := connect.CodeOf(err); {
		case err == nil:
		case code == connect.CodeInvalidArgument: // a malformed request, not a missing checkout
			return nil, err
		default: // a removed project or worktree, or one that cannot be resolved: skip it
			h.log.Warn("skill source skipped", "project", src.GetProjectId(), "path", src.GetPath(), "err", err)
			continue
		}
		add(fsx.ReadSkills(filepath.Join(c.dir, ".claude"), true, h.log), v1.SkillScope_SKILL_SCOPE_PROJECT, src.GetProjectId())
	}
	if req.Msg.GetIncludeUser() {
		add(fsx.ReadSkills(filepath.Join(h.root, ".claude"), false, h.log), v1.SkillScope_SKILL_SCOPE_USER, "")
	}
	if req.Msg.GetIncludeApp() && h.appSkills != "" {
		skills := fsx.ReadSkills(filepath.Join(h.appSkills, ".claude"), false, h.log)
		add(slices.DeleteFunc(skills, func(s fsx.Skill) bool {
			// "/name" is the project's or the user's skill when they share it.
			return s.Hidden || slices.ContainsFunc(out.Skills, func(o *v1.Skill) bool { return o.Name == s.Name })
		}), v1.SkillScope_SKILL_SCOPE_APP, "")
	}
	return connect.NewResponse(out), nil
}

// SearchFiles fuzzy-matches a query against the files and directories of one or more
// checkouts, ranked in one list. Every source must resolve: an unknown project or a bad
// path fails the request (unlike ListSkills, which skips a gone one).
func (h *Filesystem) SearchFiles(ctx context.Context, req *connect.Request[v1.SearchFilesRequest]) (*connect.Response[v1.SearchFilesResponse], error) {
	msg := req.Msg
	if msg.GetLimit() < 0 {
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("limit %d is negative", msg.GetLimit()))
	}
	named := msg.GetSources()
	switch {
	case len(named) == 0:
		named = []*v1.FileSource{{ProjectId: msg.GetProjectId(), Path: msg.GetPath()}}
	case msg.GetProjectId() != "" || msg.GetPath() != "":
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("set sources or project_id and path, not both"))
	case len(named) > fsx.MaxSearchSources:
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("%d sources, at most %d", len(named), fsx.MaxSearchSources))
	}
	if n := len(fuzzy.Words(msg.GetQuery())); n > fuzzy.MaxWords {
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("query has %d words, at most %d", n, fuzzy.MaxWords))
	}
	srcs, meta, err := h.searchSources(named)
	if err != nil {
		return nil, err
	}
	matches, truncated, includeCapped, err := h.files.SearchSources(ctx, srcs, msg.GetQuery(), int(msg.GetLimit()), msg.GetFilesOnly())
	switch {
	case err == nil:
	case errors.Is(err, context.Canceled): // the client gave up; the listing goes on
		return nil, connect.NewError(connect.CodeCanceled, err)
	case errors.Is(err, context.DeadlineExceeded):
		return nil, connect.NewError(connect.CodeDeadlineExceeded, err)
	default:
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	out := &v1.SearchFilesResponse{Truncated: truncated, IncludedCapped: includeCapped, Matches: make([]*v1.FileMatch, len(matches))}
	for i, m := range matches {
		src := meta[m.Source]
		out.Matches[i] = &v1.FileMatch{
			Path: m.Path, IsDir: m.IsDir, ProjectId: src.projectID, Checkout: src.checkout,
			PathPositions: int32s(m.PathPositions), ProjectPositions: int32s(m.NamePositions), Ignored: m.Ignored,
		}
	}
	return connect.NewResponse(out), nil
}

// checkoutSource is a search's source as the request named it.
type checkoutSource struct{ projectID, checkout string }

// searchSources resolves a search's sources (SearchFiles, SearchText): each must resolve,
// and a checkout named twice (say, by a symlink) is searched once, under its first name.
func (h *Filesystem) searchSources(named []*v1.FileSource) ([]fsx.Source, []checkoutSource, error) {
	var srcs []fsx.Source
	var meta []checkoutSource
	seen := map[string]bool{}
	for _, n := range named {
		c, err := h.resolve(n.GetProjectId(), n.GetPath())
		if err != nil {
			return nil, nil, err
		}
		if seen[c.dir] {
			continue
		}
		seen[c.dir] = true
		srcs = append(srcs, h.source(c))
		meta = append(meta, checkoutSource{projectID: c.project.ID, checkout: c.named})
	}
	return srcs, meta, nil
}

// source is a checkout as a search takes it.
func (h *Filesystem) source(c resolvedCheckout) fsx.Source {
	return fsx.Source{Dir: c.dir, Git: c.git, Name: c.project.Name, Include: h.includes(c.project)}
}

// Source is a registered project's checkout as the app's own searches take it, for the page
// operations that search too.
func (h *Filesystem) Source(projectID, checkout string) (fsx.Source, error) {
	c, err := h.resolve(projectID, checkout)
	if err != nil {
		return fsx.Source{}, err
	}
	return h.source(c), nil
}

// Index is the index that the app's own searches use.
func (h *Filesystem) Index() *fsx.FileIndex { return h.files }

// Text is the app's own text search.
func (h *Filesystem) Text() *textsearch.Searcher { return h.text }

func int32s(xs []int) []int32 {
	if len(xs) == 0 {
		return nil
	}
	out := make([]int32, len(xs))
	for i, x := range xs {
		out[i] = int32(x)
	}
	return out
}

// resolvedCheckout is a request's checkout: its project, the path as named (cleaned;
// the main worktree when the request named none), the directory it resolves to, and
// whether to list it with git.
type resolvedCheckout struct {
	project project.Project
	named   string
	dir     string
	git     bool
}

// resolve resolves a request's checkout: path (absolute, symlinks resolved, under
// home, an existing directory) or the project's main worktree, and whether to list it
// with git. The project must be registered.
func (h *Filesystem) resolve(projectID, path string) (resolvedCheckout, error) {
	if projectID == "" {
		return resolvedCheckout{}, connect.NewError(connect.CodeInvalidArgument, errors.New("project_id is required"))
	}
	r, ok := h.projects.Snapshot().Project(projectID)
	if !ok {
		return resolvedCheckout{}, connect.NewError(connect.CodeNotFound, fmt.Errorf("project %s not found", projectID))
	}
	dir := cmp.Or(path, r.Path)
	if !filepath.IsAbs(dir) {
		return resolvedCheckout{}, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("path %q must be absolute", dir))
	}
	real, err := filepath.EvalSymlinks(filepath.Clean(dir))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			if !fsx.Within(h.root, filepath.Clean(dir)) {
				return resolvedCheckout{}, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("%s is outside your home directory", dir))
			}
			return resolvedCheckout{}, connect.NewError(connect.CodeNotFound, fmt.Errorf("checkout %s does not exist", dir))
		}
		return resolvedCheckout{}, connect.NewError(connect.CodeInternal, fmt.Errorf("checkout %s: %w", dir, err))
	}
	if !fsx.Within(h.root, real) {
		return resolvedCheckout{}, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("%s is outside your home directory", dir))
	}
	if fi, err := os.Stat(real); err != nil || !fi.IsDir() {
		return resolvedCheckout{}, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("%s is not a directory", dir))
	}
	// A project without git has one checkout, its path; any other path is a worktree
	// of a git repository (or, briefly, a project that just got .git).
	git := r.Git
	if !git && path != "" && !strings.EqualFold(real, r.Path) {
		_, statErr := os.Lstat(filepath.Join(real, ".git"))
		git = statErr == nil
	}
	return resolvedCheckout{project: r, named: filepath.Clean(dir), dir: real, git: git}, nil
}

// ReadFile reads one file under home or a temp folder for the file viewer.
func (h *Filesystem) ReadFile(_ context.Context, req *connect.Request[v1.ReadFileRequest]) (*connect.Response[v1.ReadFileResponse], error) {
	m := req.Msg
	read := fsx.ReadFile
	if m.GetTail() {
		read = fsx.ReadTail
	}
	f, err := read(h.readRoots(), m.GetBaseDir(), m.GetPath(), m.GetMaxBytes())
	if err != nil {
		return nil, fileError(err)
	}
	out := &v1.ReadFileResponse{
		Contents: f.Contents, Size: f.Size, Truncated: f.Truncated, Binary: f.Binary, MimeType: f.MIMEType,
		ResolvedPath: f.Path, NotFound: f.NotFound, IsDir: f.IsDir, RealPath: f.RealPath, Mode: uint32(f.Mode),
		OutsideHome: f.OutsideHome, TruncatedStart: f.TruncatedStart, Offset: f.Offset, Media: f.Media, Etag: f.Revision,
	}
	if !f.ModifiedAt.IsZero() {
		out.ModifiedAt = f.ModifiedAt.UnixMilli()
	}
	return connect.NewResponse(out), nil
}

// WriteFile writes one file under home for the file viewer. A file that changed since
// the read is a plain field of the response, for the viewer to offer Reload or Overwrite.
func (h *Filesystem) WriteFile(_ context.Context, req *connect.Request[v1.WriteFileRequest]) (*connect.Response[v1.WriteFileResponse], error) {
	m := req.Msg
	f, _, err := h.write(fsx.WriteRequest{
		BaseDir: m.GetBaseDir(), Path: m.GetPath(), Contents: m.GetContents(),
		ModifiedAt: m.GetModifiedAt(), Size: m.GetSize(), Force: m.GetForce(), Create: m.GetCreate(),
	})
	if err != nil {
		return nil, fileError(err)
	}
	return connect.NewResponse(&v1.WriteFileResponse{
		ModifiedAt: f.ModifiedAt, Size: f.Size, ResolvedPath: f.Path, Conflict: f.Conflict, NotFound: f.NotFound,
	}), nil
}

// CheckEdit says whether the File tab could edit and save a file, for file.open
// --edit: its path, or why not. Not an RPC: the GUI asks by reading.
func (h *Filesystem) CheckEdit(_ context.Context, base, path string) (string, error) {
	p, err := h.writer.Editable(base, path)
	if err != nil {
		return "", fileError(err)
	}
	return p, nil
}

// fileError is fsx.ReadFile's or Writer.Write's error as a Connect error.
func fileError(err error) error {
	switch {
	case errors.Is(err, fsx.ErrInvalidArgument):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, fsx.ErrNotPermitted):
		return connect.NewError(connect.CodePermissionDenied, err)
	case errors.Is(err, fsx.ErrNotWritable):
		return connect.NewError(connect.CodeFailedPrecondition, err)
	case errors.Is(err, fsx.ErrDiskFull):
		return connect.NewError(connect.CodeResourceExhausted, err)
	case errors.Is(err, syscall.ENAMETOOLONG):
		return connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("the path or a name in it is too long: %w", err))
	}
	return connect.NewError(connect.CodeInternal, err)
}

// PreviewFile grants the HTML preview a URL for one file (see package preview): the
// grant's scope is the registered checkout holding the file, else its directory, else
// (home itself, a temp folder, an ancestor of the config home) the file alone. A file in a
// guarded folder (the config home outside its checkouts, ~/.ssh, ~/Library), or a link from
// outside the temp folders into one, is refused.
func (h *Filesystem) PreviewFile(ctx context.Context, req *connect.Request[v1.PreviewFileRequest]) (*connect.Response[v1.PreviewFileResponse], error) {
	m := req.Msg
	f, err := fsx.ReadFile(h.readRoots(), m.GetBaseDir(), m.GetPath(), 1)
	if err != nil {
		return nil, h.previewReadError(m.GetBaseDir(), m.GetPath(), err)
	}
	switch {
	case f.NotFound:
		return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("%s does not exist", f.Path))
	case f.IsDir:
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("%s is a directory", f.Path))
	}
	if h.previewGuarded(f.Path) {
		return nil, previewGuardedError(f.Path)
	}
	if f.OutsideHome && !h.readRoots().InTemp(f.Path) { // the route would 404 it
		return nil, connect.NewError(connect.CodeInvalidArgument,
			fmt.Errorf("%s links into a temp folder, so it cannot be previewed from here: open %s", f.Path, f.RealPath))
	}
	scope, single := h.previewScope(f.Path)
	if !single && !preview.InTree(scope, f.RealPath) {
		// The page is a link out of its folder, where a tree's links are not followed
		// (preview.InTree): it is served alone.
		scope, single = f.Path, true
	}
	var grant, rel string
	if single {
		grant, err = h.grants.GrantFile(f.Path)
		rel = filepath.Base(f.Path)
	} else if grant, err = h.grants.Grant(scope); err == nil {
		rel, err = filepath.Rel(scope, f.Path)
	}
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, fmt.Errorf("preview %s: %w", f.Path, err))
	}
	url := h.previewURL(grant, filepath.ToSlash(rel), req.Msg.GetGrantHost())
	return connect.NewResponse(&v1.PreviewFileResponse{Url: url, Scope: scope, SingleFile: single,
		Page: h.pageAccess(ctx, f.Path)}), nil
}

// previewGuarded reports whether the file at p, or where its symlinks lead, is guarded;
// the route would 404 it.
func (h *Filesystem) previewGuarded(p string) bool {
	real, err := filepath.EvalSymlinks(p)
	return h.grants.Guarded(p) || (err == nil && h.grants.Guarded(real))
}

func previewGuardedError(p string) error {
	return connect.NewError(connect.CodeInvalidArgument,
		fmt.Errorf("%s is in a protected folder (Code Foundry's own data, credentials or ~/Library), so it cannot be previewed", p))
}

// previewReadError is PreviewFile's error for a failed read of path. A guarded file macOS
// also refused says it is guarded: allowing it in System Settings would not help.
func (h *Filesystem) previewReadError(baseDir, path string, err error) error {
	if errors.Is(err, fsx.ErrNotPermitted) {
		if p, perr := fsx.ResolveReadPath(h.root, baseDir, path); perr == nil && h.previewGuarded(p) {
			return previewGuardedError(p)
		}
	}
	return fileError(err)
}

// previewScope is what a preview of file may read: the deepest registered project or
// worktree path holding it (so "../assets/app.css" from docs/ resolves), else the file's
// own directory, as long as the grants allow that tree (never home, an ancestor of the
// config home, a temp folder or a guarded folder). Otherwise it is the file alone (single).
func (h *Filesystem) previewScope(file string) (scope string, single bool) {
	best := ""
	consider := func(p string) {
		if p != "" && len(p) > len(best) && fsx.Within(p, file) && p != file && h.grants.Allows(p) {
			best = p
		}
	}
	for _, r := range h.projects.Snapshot().Projects {
		consider(r.Path)
		for _, w := range r.Worktrees {
			consider(w.Path)
		}
	}
	if best != "" {
		return best, false
	}
	if dir := filepath.Dir(file); h.grants.Allows(dir) {
		return dir, false
	}
	return file, true
}

// ViewableFiles uses the same guarded open and bounded type sniff as ReadFile.
// A one-byte limit skips the payload read after classification, even for large files.
func (h *Filesystem) ViewableFiles(ctx context.Context, req *connect.Request[v1.ViewableFilesRequest]) (*connect.Response[v1.ViewableFilesResponse], error) {
	if len(req.Msg.Paths) > 64 {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("at most 64 paths per request"))
	}
	out := &v1.ViewableFilesResponse{}
	for _, p := range req.Msg.Paths {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		ok, missing := h.readRoots().Probe("", p)
		if missing {
			out.Missing = append(out.Missing, p)
		}
		if ok {
			out.Paths = append(out.Paths, p)
		}
	}
	return connect.NewResponse(out), nil
}

// InferFiles is the slow path for relative markdown references only. Bound
// automatic probes to two hits. An open chooser pages through verified results.
func (h *Filesystem) InferFiles(ctx context.Context, req *connect.Request[v1.InferFilesRequest]) (*connect.Response[v1.InferFilesResponse], error) {
	m := req.Msg
	if len(m.Sources) == 0 || len(m.Sources) > fsx.MaxSearchSources || len(m.Paths) == 0 || len(m.Paths) > 64 || (m.Choices && len(m.Paths) != 1) || (!m.Choices && m.Offset != 0) {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("invalid file inference batch"))
	}
	for _, p := range m.Paths {
		if !filepath.IsLocal(p) || filepath.Clean(p) != p || p == "." || strings.HasPrefix(p, "~/") || len(p) > 4096 {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("expected a checkout-relative file path"))
		}
	}
	sources, meta, err := h.searchSources(m.Sources)
	if err != nil && len(m.Sources) > 1 {
		// A removed workspace member cannot establish uniqueness among
		// siblings. A confirmed match in the primary still takes priority.
		sources, meta, err = h.searchSources(m.Sources[:1])
	}
	if err != nil {
		return nil, err
	}
	limit := 2
	if m.Choices {
		limit = 51
	}
	rows, err := h.files.InferFiles(ctx, h.readRoots(), sources, m.Paths, int(m.Offset), limit)
	if err != nil {
		return nil, err
	}
	out := &v1.InferFilesResponse{}
	for i, row := range rows {
		result := &v1.InferredFile{Path: m.Paths[i]}
		if m.Choices && len(row) == limit {
			result.More = true
			row = row[:limit-1]
		}
		for _, hit := range row {
			src := meta[hit.Source]
			result.Matches = append(result.Matches, &v1.FileMatch{Path: hit.Path, ProjectId: src.projectID, Checkout: src.checkout, Ignored: hit.Ignored})
		}
		out.Results = append(out.Results, result)
	}
	return connect.NewResponse(out), nil
}
