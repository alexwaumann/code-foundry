package api

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/shot"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Page checks (page.check): the daemon has no browser, so the app's host renders the page in
// its hidden shot window, as a card of the thread it acts for would, and answers what the
// render saw. The broker is the plugin shots' one.

const (
	// PageCheckWidth is a check's card width when none is asked for: a thread pane's
	// conversation column on a laptop screen.
	PageCheckWidth = 720
	// PageCheckHeight is the shot window's height for a check: the tallest card frame a
	// check draws (a taller page asks in vain and is cut there).
	PageCheckHeight = 2400
	// PageCheckSettle is how long a check waits for the page to settle when not told, and
	// PageCheckSettleMax the most it may be told.
	PageCheckSettle    = 5 * time.Second
	PageCheckSettleMax = 10 * time.Second
)

// ErrNoWindow is a check with no app to render the page: it says so rather than "no errors".
var ErrNoWindow = errors.New("no Code Foundry window is open to render the page, so nothing was checked (open the app: code-foundry gui)")

// WithChecks serves CheckPage from b, whose capturer is the app's host (UiService.WatchShots).
func (h *Page) WithChecks(b *shot.Broker) *Page {
	h.shots = b
	return h
}

// CheckPage is page.check: the host renders the page once and reports.
func (h *Page) CheckPage(ctx context.Context, p command.CheckPageParams) (*command.CheckPageResult, error) {
	if h.shots == nil {
		return nil, connect.NewError(connect.CodeUnimplemented, errors.New("this daemon checks no pages"))
	}
	width, err := shotSize("width", int32(p.Width), PageCheckWidth, shot.MinWidth, shot.MaxWidth)
	if err != nil {
		return nil, err
	}
	settle, err := checkSettle(p.SettleMS)
	if err != nil {
		return nil, err
	}
	a, err := h.store.Access(ctx, h.path(p.Path))
	if err != nil {
		return nil, pageError(err)
	}
	thread, err := checkThread(a, p.ThreadID)
	if err != nil {
		return nil, err
	}
	res, err := h.shots.Shoot(ctx, &v1.ShotRequest{Width: width, Height: PageCheckHeight, Page: &v1.PageShot{
		Path: a.Path, ThreadId: thread, SettleMs: int32(settle.Milliseconds()), Png: p.PNG,
	}})
	if err != nil {
		return nil, checkError(err)
	}
	if res.PageReport != nil {
		res.PageReport.Problems = append(res.PageReport.Problems, h.otherContract(ctx, a.Path)...)
	}
	return &command.CheckPageResult{Report: res.PageReport, PNG: res.PNG, Width: int(width), ThreadID: thread, Path: a.Path}, nil
}

// otherContract is what the page's own file has of another contract than this Code Foundry's,
// for which the render shows no sign: the calls behind a click did not run in it.
func (h *Page) otherContract(ctx context.Context, path string) []*v1.PageCheckProblem {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	text, err := io.ReadAll(io.LimitReader(f, page.MaxArtifactDocument))
	if err != nil {
		return nil
	}
	takes, err := h.store.TakesSelfContained(ctx, path)
	return command.OtherContract(string(text), takes || err != nil)
}

// checkSettle is a check's settle bound: PageCheckSettle for 0, else ms within (0, PageCheckSettleMax].
func checkSettle(ms int) (time.Duration, error) {
	d := time.Duration(ms) * time.Millisecond
	switch {
	case ms == 0:
		return PageCheckSettle, nil
	case d < 0 || d > PageCheckSettleMax:
		return 0, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("settle %v is out of bounds (up to %v)", d, PageCheckSettleMax))
	}
	return d, nil
}

// checkThread is the thread the page acts for in a check: the asking thread when it owns
// the page, else its first owner, as a File tab does; "" for a page no thread owns. An
// untrusted page has no bridge, and a check of it would only report that.
func checkThread(a page.Access, asking string) (string, error) {
	switch {
	case !a.Trusted:
		return "", connect.NewError(connect.CodeFailedPrecondition,
			fmt.Errorf("%s is not trusted, so it would run without Code Foundry; the user can trust it in the app", a.Path))
	case a.Owns(asking):
		return asking, nil
	}
	return a.Owner, nil
}

// checkError is a check that got no report, as the CLI prints it.
func checkError(err error) error {
	switch {
	case errors.Is(err, shot.ErrNoCapturer):
		return refuse.Said(pageapi.Unavailable, ErrNoWindow) // until a window of the app is open
	case errors.Is(err, shot.ErrTimeout), errors.Is(err, context.DeadlineExceeded):
		return connect.NewError(connect.CodeDeadlineExceeded, fmt.Errorf("not checked: %w", err))
	case errors.Is(err, shot.ErrGone), errors.Is(err, shot.ErrBusy):
		return refuse.Said(pageapi.Unavailable, fmt.Errorf("not checked: %w", err))
	case errors.Is(err, context.Canceled):
		return connect.NewError(connect.CodeCanceled, err)
	}
	return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("not checked: %w", err))
}
