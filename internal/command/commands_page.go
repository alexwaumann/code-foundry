package command

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	pagestore "github.com/alexwaumann/code-foundry/internal/store/page"
)

// page.get, page.trust.set and page.update.dismiss: who owns an HTML page, whether it may use
// Code Foundry, and whether it is to be left as it is.
// The agent guide leaves them out (NoIndex): trust is the user's to give, not an agent's
// work; `help page.get` still has them.

// PageBackend is the page store as the page.* commands use it; *pagestore.Store implements it.
type PageBackend interface {
	SetTrust(ctx context.Context, path, revision, action string) (pagestore.Access, error)
	DismissUpdate(ctx context.Context, path string) (pagestore.Access, error)
	Access(ctx context.Context, path string) (pagestore.Access, error)
}

var _ PageBackend = (*pagestore.Store)(nil)

const pageCategory = "Pages"

// PageView is the page.* commands' JSON. OwnerThread is the page's first owner (its
// default thread; docs/notes/page-storage-per-file.md) and Owners every owner, first
// first; a source is "shown", "written", "pages-directory" or "" (no owner).
type PageView struct {
	// Trusted is whether the page may use Code Foundry. TrustedByUser: by the user's own
	// decision, not because a thread created it.
	Trusted       bool   `json:"trusted"`
	TrustedByUser bool   `json:"trusted_by_user,omitempty"`
	TrustRevision string `json:"trust_revision,omitempty"`
	TrustHistory  string `json:"trust_history,omitempty"`
	// Credentials are a trusted page's saved keys, never their values.
	Credentials   []PageCredentialView `json:"credentials,omitempty"`
	ArtifactID    string               `json:"artifact_id,omitempty"`
	DocumentID    string               `json:"document_id,omitempty"`
	ArtifactSDK   bool                 `json:"artifact_sdk,omitempty"`
	DirectPreview bool                 `json:"direct_preview,omitempty"`
	// UpdateDismissed: the user said that the page works although it was written for an earlier
	// contract, so it may act.
	UpdateDismissed bool            `json:"updateDismissed,omitempty"`
	Path            string          `json:"path"`
	OwnerThread     string          `json:"owner_thread"`
	OwnerSource     string          `json:"owner_source"`
	Owners          []PageOwnerView `json:"owners"`
}

// PageCredentialView is a saved key in PageView: Service is the only one it is sent to.
type PageCredentialView struct {
	Key     string `json:"key"`
	Service string `json:"service,omitempty"`
}

// PageOwnerView is one owner of a page in PageView.
type PageOwnerView struct {
	Thread string `json:"thread"`
	Source string `json:"source"`
}

func pageView(a pagestore.Access) PageView {
	v := PageView{Path: a.Path, ArtifactID: a.ArtifactID, DocumentID: a.DocumentID, ArtifactSDK: a.ArtifactSDK, DirectPreview: a.DirectPreview, OwnerThread: a.Owner, OwnerSource: a.How(), Owners: []PageOwnerView{}}
	v.Trusted, v.TrustedByUser, v.TrustRevision, v.TrustHistory = a.Trusted, a.TrustedByUser, a.TrustRevision, a.TrustHistory
	v.UpdateDismissed = a.UpdateDismissed
	for _, c := range a.Credentials {
		v.Credentials = append(v.Credentials, PageCredentialView(c))
	}
	for _, o := range a.Owners {
		v.Owners = append(v.Owners, PageOwnerView{Thread: o.Thread, Source: o.How})
	}
	return v
}

// ownerWhy says how a thread owns a page.
func ownerWhy(how string) string {
	switch how {
	case pagestore.Written:
		return "it wrote the page"
	case pagestore.PagesDirectory:
		return "its pages directory"
	}
	return "it showed the page"
}

// pageMessage is a page's state in a few lines.
func pageMessage(a pagestore.Access) string {
	var b strings.Builder
	b.WriteString(a.Path + "\n")
	switch {
	case a.TrustedByUser:
		b.WriteString("Trusted by you: it may use Code Foundry")
	case a.Trusted:
		b.WriteString("Trusted, created in Code Foundry: it may use Code Foundry")
	default:
		b.WriteString("Not trusted: shown in a sandbox, without Code Foundry")
	}
	switch len(a.Owners) {
	case 0:
		b.WriteString("\nowner: none")
	case 1:
		fmt.Fprintf(&b, "\nowner: thread %s (%s)", a.Owner, ownerWhy(a.Owners[0].How))
	default:
		whys := make([]string, len(a.Owners))
		for i, o := range a.Owners {
			whys[i] = fmt.Sprintf("thread %s (%s)", o.Thread, ownerWhy(o.How))
		}
		fmt.Fprintf(&b, "\nowners: %s: a view of one of them acts for that thread, any other for %s", strings.Join(whys, ", "), a.Owner)
	}
	for _, c := range a.Credentials {
		fmt.Fprintf(&b, "\nsaved key: %s", c.Key)
		if c.Service != "" {
			fmt.Fprintf(&b, " (only for %s)", c.Service)
		}
	}
	return b.String()
}

// RegisterPage registers the page owner and trust commands. A nil backend registers them
// failing with Unimplemented.
func RegisterPage(r *Registry, b PageBackend) error {
	pathArg := ArgSpec{Name: "path", Type: Path, Required: true, Positional: true,
		Description: "The page: an .html or .htm file under the home directory (absolute, ~/…, or relative to the current directory)"}
	return r.RegisterAll(
		pageTrustCommand(b, pathArg),
		pageUpdateCommand(b, pathArg),
		Command{
			Name:      "page.get",
			NoPalette: true,
			NoIndex:   true,
			ReadOnly:  true,
			Title:     "Show Page Trust",
			Description: "Show whether an HTML page is trusted to use Code Foundry, the keys saved for it (never their values) " +
				"and which threads own it: each that showed or wrote it, and the thread whose pages directory holds it.",
			Category:     pageCategory,
			NoKeybinding: true,
			Args:         []ArgSpec{pathArg},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if b == nil {
					return Result{}, errNoPages
				}
				acc, err := b.Access(ctx, a.Path("path"))
				if err != nil {
					return Result{}, pageErr(err)
				}
				return Result{Message: pageMessage(acc), JSON: pageView(acc)}, nil
			},
		},
	)
}

var errNoPages = connect.NewError(connect.CodeUnimplemented, errors.New("this daemon keeps no pages' owners"))

// pageErr is a page store error as the commands return it.
func pageErr(err error) error {
	switch {
	case errors.Is(err, pagestore.ErrInvalidArgument):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, pagestore.ErrNotFound):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, pagestore.ErrUnverifiedArtifact), errors.Is(err, pagestore.ErrArtifactTooLarge):
		return connect.NewError(connect.CodeFailedPrecondition, err)
	case errors.Is(err, pagestore.ErrStaleTrust):
		return connect.NewError(connect.CodeAborted, err)
	case errors.Is(err, pagestore.ErrGuarded), errors.Is(err, pagestore.ErrRefused):
		return connect.NewError(connect.CodePermissionDenied, err)
	}
	return err
}
