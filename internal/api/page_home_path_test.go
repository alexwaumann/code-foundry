package api

import (
	"context"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
)

// A page named by its "~/" path is the page at the resolved path: the same storage and the same
// trust, and a guarded folder is refused by either name.
func TestAPageByItsHomePath(t *testing.T) {
	e := newPageEnv(t)
	provider := &artifactProvider{reading: make(chan context.Context, 8), finish: make(chan struct{})}
	close(provider.finish)
	h := NewPage(e.store, e.root, nil).WithResources(provider)
	reads, _ := pageReadsOf(t, h)
	srv := httptest.NewServer(asWindow(h.Route().Handler))
	t.Cleanup(srv.Close)
	pages := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
	home, resolved := htmlRef("~/trusted.html", "", ""), htmlRef(filepath.Join(e.root, "trusted.html"), "", "")
	store := func(ref *v1.PageRef, set *v1.PageStorageSet) (map[string]string, error) {
		req := &v1.StorePageRequest{Page: ref}
		if set != nil {
			req.Change = &v1.StorePageRequest_Set{Set: set}
		}
		res, err := pages.Store(t.Context(), connect.NewRequest(req))
		if err != nil {
			return nil, err
		}
		return res.Msg.GetValues(), nil
	}
	read := func(ref *v1.PageRef) error {
		_, err := reads.Invoke(t.Context(), htmlRead(ref, "pr.list", "{}"))
		if err == nil {
			<-provider.reading
		}
		return err
	}

	value := `"by home"`
	if _, err := store(home, &v1.PageStorageSet{Key: "k", Value: &value}); err != nil {
		t.Fatal(err)
	}
	if got, err := store(resolved, nil); err != nil || got["k"] != value {
		t.Fatalf("the storage by the resolved path: %v %v", got, err)
	}
	if err := read(home); err != nil {
		t.Fatalf("a read by the home path: %v", err)
	}
	e.trust(t, filepath.Join(e.root, "trusted.html"), false)
	for _, ref := range []*v1.PageRef{home, resolved} {
		if err := read(ref); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("a read of %s once untrusted: %v", ref.GetHtml().GetPath(), err)
		}
	}
	e.trust(t, filepath.Join(e.root, "trusted.html"), true)
	if err := read(home); err != nil {
		t.Fatalf("a read by the home path, trusted again: %v", err)
	}

	for _, ref := range []*v1.PageRef{htmlRef("~/.ssh/key.html", "", ""), htmlRef(filepath.Join(e.root, ".ssh/key.html"), "", "")} {
		if _, err := store(ref, nil); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("the storage of %s: %v", ref.GetHtml().GetPath(), err)
		}
		if err := read(ref); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("a read of %s: %v", ref.GetHtml().GetPath(), err)
		}
	}
}
