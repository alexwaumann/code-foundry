package desktop

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

// target is a checked OpenOptions.
type target struct {
	dir  string // symlinks resolved
	file string // absolute; empty for the folder
	// projectID and branch are those of the registered worktree containing dir, if any.
	projectID, branch string
}

// path is what is opened: the file, else the folder.
func (t target) path() string { return cmp.Or(t.file, t.dir) }

func (m *Manager) resolve(o OpenOptions) (target, error) {
	dir, err := operation.Directory(o.Dir)
	if err != nil {
		return target{}, err
	}
	t := target{dir: dir}
	if t.file, err = m.resolveFile(dir, o.File); err != nil {
		return target{}, err
	}
	if m.opts.Projects != nil {
		p, w, _ := m.opts.Projects.Snapshot().Containing(dir)
		t.projectID, t.branch = p.ID, w.Branch
	}
	return t, nil
}

// resolveFile makes file absolute against dir and checks it (symlinks resolved when it
// exists) is under the root. Empty stays empty.
func (m *Manager) resolveFile(dir, file string) (string, error) {
	if file == "" {
		return "", nil
	}
	p := file
	if !filepath.IsAbs(p) {
		p = filepath.Join(dir, p)
	}
	p = filepath.Clean(p)
	check := p
	if real, err := filepath.EvalSymlinks(p); err == nil {
		check = real
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", fmt.Errorf("%w: file %s: %v", operation.ErrInvalidArgument, file, err)
	}
	if m.opts.Root == "" || !fsx.Within(m.opts.Root, check) {
		return "", fmt.Errorf("%w: %s is outside your home directory", operation.ErrInvalidArgument, file)
	}
	return p, nil
}

// launch runs argv as an operation in t and waits for it; opened is its summary when it
// works. Launches from one folder take turns, so the last one asked for ends in front. A
// URL has no folder and waits for nothing.
func (m *Manager) launch(ctx context.Context, kind operation.Kind, title string, t target, opened, url string, argv []string) (operation.Op, error) {
	return m.submit(ctx, kind, title, t, func(ctx context.Context, r *operation.Run) (string, string, error) {
		if _, err := r.Exec(ctx, operation.Cmd{Dir: cmp.Or(t.dir, "/"), Name: argv[0], Args: argv[1:]}); err != nil {
			return "", url, err
		}
		return opened, url, nil
	})
}

func (m *Manager) submit(ctx context.Context, kind operation.Kind, title string, t target, body func(context.Context, *operation.Run) (string, string, error)) (operation.Op, error) {
	return m.exec.Submit(ctx, operation.Request{
		Op:   operation.Op{Kind: kind, Title: title, WorktreePath: t.dir, ProjectID: t.projectID, Branch: t.branch},
		Lane: t.dir,
		Body: body,
	})
}

// OpenEditor implements Launcher: the folder, or o.File (at o.Line where the editor
// takes one; editorArgs), in the configured editor, or with o.App in that app.
func (m *Manager) OpenEditor(ctx context.Context, o OpenOptions) (operation.Op, error) {
	t, err := m.resolve(o)
	if err != nil {
		return operation.Op{}, err
	}
	what := filepath.Base(t.path())
	if o.App != "" {
		app, err := m.editorApp(ctx, o.App)
		if err != nil {
			return operation.Op{}, err
		}
		return m.launch(ctx, operation.KindOpenEditor, "Open "+what+" in "+app.Name, t,
			"opened "+what+" in "+app.Name, "", []string{m.opts.Open, "-b", app.BundleID, t.path()})
	}
	env := systemEditorEnv()
	if m.opts.editorEnv != nil {
		env = *m.opts.editorEnv
	} else {
		env.apps = func() []EditorApp { return m.EditorApps(ctx, false) }
	}
	argv, err := resolveEditor(m.opts.Editor(), PathPlaceholder, env)
	switch {
	case errors.Is(err, operation.ErrInvalidArgument):
		return operation.Op{}, err
	case err != nil: // no editor: the op fails with the reason
		return m.submit(ctx, operation.KindOpenEditor, "Open "+filepath.Base(t.dir)+" in editor", t, func(_ context.Context, r *operation.Run) (string, string, error) {
			r.Note("%v", err)
			return "", "", err
		})
	case t.file != "":
		argv = editorArgs(argv, t.file, o.Line)
	default:
		argv = withPath(argv, t.dir)
	}
	return m.launch(ctx, operation.KindOpenEditor, "Open "+what+" in editor", t, "opened "+what+" in "+editorName(argv), "", argv)
}

// Reveal implements Launcher: `open -R <path>` selects the folder, or o.File, in Finder.
func (m *Manager) Reveal(ctx context.Context, o OpenOptions) (operation.Op, error) {
	t, err := m.resolve(o)
	if err != nil {
		return operation.Op{}, err
	}
	return m.launch(ctx, operation.KindReveal, "Open "+filepath.Base(t.path())+" in Finder", t,
		"opened "+t.path()+" in Finder", "", []string{m.opts.Open, "-R", t.path()})
}

// OpenURL implements Launcher. Only absolute http(s) URLs are opened: `open` would
// happily launch file:// paths or custom schemes.
func (m *Manager) OpenURL(ctx context.Context, rawURL string) (operation.Op, error) {
	s, err := httpURL(rawURL)
	if err != nil {
		return operation.Op{}, err
	}
	return m.launch(ctx, operation.KindOpenURL, "Open "+s, target{}, "opened "+s, s, []string{m.opts.Open, s})
}

// OpenURLIn opens rawURL as OpenURL does, as a step of the operation r is the run of.
func (m *Manager) OpenURLIn(ctx context.Context, r *operation.Run, rawURL string) error {
	s, err := httpURL(rawURL)
	if err != nil {
		return err
	}
	_, err = r.Exec(ctx, operation.Cmd{Name: m.opts.Open, Args: []string{s}})
	return err
}

func httpURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("%w: %q is not an http(s) URL", operation.ErrInvalidArgument, raw)
	}
	return u.String(), nil
}
