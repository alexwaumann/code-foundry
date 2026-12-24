package daemon

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bridge"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageexport"
	"github.com/alexwaumann/code-foundry/internal/pagelib"
	"github.com/alexwaumann/code-foundry/internal/store/desktop"
)

// A page outside the app: page.open --browser and page.export. Both take the page at the URL
// that a tab loads it from, its own origin on the pages listener (FilesystemService.PreviewFile),
// so they reach what the page reaches there and nothing else.

// pageURL is the page at path on its own origin.
func pageURL(ctx context.Context, files *api.Filesystem, path string) (*url.URL, error) {
	res, err := files.PreviewFile(ctx, connect.NewRequest(&v1.PreviewFileRequest{Path: path, GrantHost: true}))
	if err != nil {
		return nil, err
	}
	return url.Parse(res.Msg.GetUrl())
}

// pageInBrowser is command.ViewDeps.PageInBrowser.
func pageInBrowser(files *api.Filesystem, open *desktop.Manager) func(ctx context.Context, path string) (string, error) {
	return func(ctx context.Context, path string) (string, error) {
		u, err := pageURL(ctx, files, path)
		if err != nil {
			return "", err
		}
		if u.Host == "" {
			return "", connect.NewError(connect.CodeFailedPrecondition, errors.New("this daemon serves no pages, so a browser cannot load one"))
		}
		if _, err := open.OpenURL(ctx, u.String()); err != nil {
			return "", err
		}
		return u.String(), nil
	}
}

// pageExporter is command.PageExportDeps.Export, which reads through pages, the pages listener's
// handler, in this process.
func pageExporter(files *api.Filesystem, pages http.Handler) command.PageExporter {
	return func(ctx context.Context, path string) ([]byte, []string, error) {
		u, err := pageURL(ctx, files, path)
		if err != nil {
			return nil, nil, err
		}
		res, err := pageexport.Export(ctx, u, fetchFrom(pages), pageexport.Paths{Library: libraryModule, Bridge: isBridge})
		if errors.Is(err, pageexport.ErrTooLarge) {
			return nil, nil, connect.NewError(connect.CodeInvalidArgument, err)
		}
		return res.HTML, res.Warnings, err
	}
}

// libraryModule says whether p is one of the page library's scripts other than the Tailwind
// runtime, which is one file: the React modules, which load hundreds of chunks.
func libraryModule(p string) bool {
	if !strings.HasPrefix(p, pagelib.OldPrefix) || !strings.HasSuffix(p, ".js") || isBridge(p) {
		return false
	}
	return path.Base(p) != "tailwind.js"
}

func isBridge(p string) bool { return p == bridge.Path || p == bridge.OldPath }

// fetchFrom asks h for a URL, as a page's own request would.
func fetchFrom(h http.Handler) pageexport.Fetch {
	return func(ctx context.Context, u *url.URL) ([]byte, string, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			return nil, "", err
		}
		req.RemoteAddr = "127.0.0.1:0"
		w := &recorder{header: http.Header{}}
		h.ServeHTTP(w, req)
		switch {
		case w.over:
			return nil, "", pageexport.ErrTooLarge
		case w.code == http.StatusNotFound:
			return nil, "", errors.New("not found")
		case w.code != http.StatusOK && w.code != 0:
			return nil, "", fmt.Errorf("the daemon answered %d", w.code)
		}
		return w.body.Bytes(), w.header.Get("Content-Type"), nil
	}
}

// recorder keeps one response, at most pageexport.MaxBytes of it.
type recorder struct {
	header http.Header
	code   int
	body   bytes.Buffer
	over   bool
}

func (r *recorder) Header() http.Header { return r.header }

func (r *recorder) WriteHeader(code int) {
	if r.code == 0 {
		r.code = code
	}
}

func (r *recorder) Write(b []byte) (int, error) {
	r.WriteHeader(http.StatusOK)
	if r.body.Len()+len(b) > pageexport.MaxBytes {
		r.over = true
		return 0, pageexport.ErrTooLarge
	}
	return r.body.Write(b)
}
