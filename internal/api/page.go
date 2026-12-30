package api

import (
	"context"
	"errors"
	"path/filepath"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
	"github.com/alexwaumann/code-foundry/internal/shot"
	"github.com/alexwaumann/code-foundry/internal/store/page"
)

// PageStore is the page store (*page.Store) as PageService, PreviewFile and the page.*
// commands use it.
type PageStore interface {
	Access(ctx context.Context, path string) (page.Access, error)
	BeginArtifactUse(context.Context, page.ArtifactDocument) (context.Context, func(), error)
	CheckArtifactUse(context.Context, page.ArtifactDocument) error
	HoldArtifact(ctx context.Context, doc page.ArtifactDocument, view string) (context.Context, func(), error)
	HeldArtifact(doc page.ArtifactDocument, view string) (context.Context, bool)
	ArtifactCredential(context.Context, page.ArtifactCredentialRequest) (page.CredentialStatus, error)
	OpenArtifact(ctx context.Context, path, documentID string) (page.Access, []byte, error)
	Allow(ctx context.Context, path string) (page.Access, error)
	TakesSelfContained(ctx context.Context, path string) (bool, error)
	Storage(ctx context.Context, path string) (map[string]string, error)
	SetStorage(ctx context.Context, path, key string, value *string) (map[string]string, error)
}

var _ PageStore = (*page.Store)(nil)

// Page implements codefoundryv1connect.PageServiceHandler over the page store.
type Page struct {
	store     PageStore
	plugins   *Plugin // a plugin's page: Store, Fetch, Report and Backend (WithPlugins)
	resources ArtifactResources
	actions   artifactActions
	home      string
	fetch     *proxyfetch.Client
	shots     *shot.Broker // nil: CheckPage is unimplemented (WithChecks)
	// asks are the questions that pages' acts wait on (page_act.go).
	asks *pageAsks
	// sessions are the pages' watches that an act's reply may settle (page_settled.go).
	sessions pageSessions
}

var _ codefoundryv1connect.PageServiceHandler = (*Page)(nil)

// NewPage returns a PageService handler; home expands a "~/" path. fetch makes the
// pages' requests; nil makes ProxyFetch Unimplemented.
func NewPage(store PageStore, home string, fetch *proxyfetch.Client) *Page {
	return &Page{store: store, home: home, fetch: fetch, asks: newPageAsks()}
}

// WithWindows has the pages' questions end with the window that shows them (open lists the open
// ones and those kept for a moment after their stream ended, Clients.Kept: call PruneQuestions as
// they change), and tells that window through emit when one ends because its page or the window
// went, so that its dialog closes with a word to the user (ShowView dialog.close, with said).
func (h *Page) WithWindows(open func() []string, emit command.Emitter) *Page {
	h.asks.mu.Lock()
	defer h.asks.mu.Unlock()
	h.asks.windows = open
	h.asks.closed = func(id, window, said string) {
		emit.Emit(&v1.UiIntent{Intent: &v1.UiIntent_ShowView_{ShowView: &v1.UiIntent_ShowView{
			Name: command.ViewDialogClose, Params: map[string]string{"id": id, "window": window, "said": said},
		}}})
	}
	return h
}

// PruneQuestions ends the pages' questions whose window went and was not kept (WithWindows).
func (h *Page) PruneQuestions() { h.asks.prune() }

// Route mounts the service.
func (h *Page) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewPageServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// ExpandPagePath is path with a leading "~/" (or a bare "~") made home.
func ExpandPagePath(home, path string) string {
	if path == "~" {
		return home
	}
	if rest, ok := strings.CutPrefix(path, "~/"); ok && home != "" {
		return filepath.Join(home, rest)
	}
	return path
}

func (h *Page) path(p string) string { return ExpandPagePath(h.home, p) }

// fetcher is the page a request is for: the trusted self-contained page whose document it
// names, or the trusted page at its path, which windowPage resolved.
func (h *Page) fetcher(ctx context.Context, doc page.ArtifactDocument) (page.Access, error) {
	path := doc.Path
	if doc.DocumentID == "" {
		return h.store.Allow(ctx, path)
	}
	// What the shell passed to get this document: trust in the path, and the bytes there now.
	a, _, err := h.store.OpenArtifact(ctx, path, doc.DocumentID)
	if err == nil && (!a.ArtifactSDK || a.ArtifactID != doc.ArtifactID) {
		err = page.ErrRefused
	}
	return a, err
}

// PageAccessProto is a page's access as the API says it.
func PageAccessProto(a page.Access) *v1.PageAccess {
	out := &v1.PageAccess{Path: a.Path, ArtifactId: a.ArtifactID, DocumentId: a.DocumentID, ArtifactSdk: a.ArtifactSDK, DirectPreview: a.DirectPreview, OwnerThread: a.Owner, OwnerSource: ownerSourceProto(a.How())}
	out.Trusted, out.TrustedByUser, out.TrustRevision, out.TrustHistory = a.Trusted, a.TrustedByUser, a.TrustRevision, a.TrustHistory
	out.UpdateDismissed = a.UpdateDismissed
	for _, o := range a.Owners {
		out.Owners = append(out.Owners, &v1.PageOwner{ThreadId: o.Thread, Source: ownerSourceProto(o.How)})
	}
	return out
}

func ownerSourceProto(how string) v1.PageOwnerSource {
	switch how {
	case page.Written:
		return v1.PageOwnerSource_PAGE_OWNER_SOURCE_WRITTEN
	case page.Shown:
		return v1.PageOwnerSource_PAGE_OWNER_SOURCE_SHOWN
	case page.PagesDirectory:
		return v1.PageOwnerSource_PAGE_OWNER_SOURCE_PAGES_DIRECTORY
	}
	return v1.PageOwnerSource_PAGE_OWNER_SOURCE_UNSPECIFIED
}

// UnavailablePage is the access of a file that is no page the bridge is given, err saying
// why (without the store's sentinel, "invalid argument: ").
func UnavailablePage(err error) *v1.PageAccess {
	reason := err.Error()
	for _, s := range []error{page.ErrInvalidArgument, page.ErrNotFound, page.ErrGuarded} {
		reason = strings.TrimPrefix(reason, s.Error()+": ")
	}
	return &v1.PageAccess{UnavailableReason: reason}
}

// withAccess is err, a refusal of the HTML page at path, with the page's access as a detail when
// it is refused for its trust: the window draws the page's trust card again from it.
func (h *Page) withAccess(ctx context.Context, path string, err error) error {
	var ce *connect.Error
	if !errors.Is(err, page.ErrRefused) || !errors.As(err, &ce) {
		return err
	}
	if a, aerr := h.store.Access(ctx, path); aerr == nil {
		if d, derr := connect.NewErrorDetail(PageAccessProto(a)); derr == nil {
			ce.AddDetail(d)
		}
	}
	return ce
}

// pageError is a page store error as a Connect error.
func pageError(err error) error {
	var ce *connect.Error
	if errors.As(err, &ce) {
		return err
	}
	code := connect.CodeInternal
	switch {
	case errors.Is(err, page.ErrInvalidArgument):
		code = connect.CodeInvalidArgument
	case errors.Is(err, page.ErrNotFound):
		code = connect.CodeNotFound
	case errors.Is(err, page.ErrGuarded), errors.Is(err, page.ErrRefused):
		code = connect.CodePermissionDenied
	case errors.Is(err, page.ErrArtifactTooLarge), errors.Is(err, page.ErrStorageFull):
		return tooLarge(err)
	case errors.Is(err, page.ErrUnverifiedArtifact), errors.Is(err, page.ErrStaleTrust):
		code = connect.CodeFailedPrecondition
	case errors.Is(err, context.Canceled):
		code = connect.CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		code = connect.CodeDeadlineExceeded
	}
	return connect.NewError(code, err)
}
