package main

/*
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
extern void cfEditCredential(uintptr_t token, const char *pageID, const char *plugin, const char *key, const char *warning, bool replace, bool backend, bool service, int maxBytes);
extern void cfCancelCredential(uintptr_t token);
*/
import "C"

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"runtime/cgo"
	"time"
	"unsafe"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
)

// ConfigurePageCredential opens a secure sheet for the mounted document.
// Only an accepted/cancelled result crosses the Wails bridge.
func (s *DaemonService) ConfigurePageCredential(ctx context.Context, pageID, instance, binding, key, origin string) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	pages, err := s.windowPages(ctx)
	if err != nil {
		return false, errors.New("credential service unavailable")
	}
	page := &v1.PageRef{Page: &v1.PageRef_Plugin{Plugin: &v1.PluginPageRef{Instance: instance, Binding: binding}}}
	req := &v1.PageCredentialRequest{Page: page, Key: key, ServiceOrigin: origin}
	before, err := pages.Credential(ctx, connect.NewRequest(req))
	if err != nil {
		return false, errors.New("could not verify the plugin credential")
	}
	value, err := promptCredential(ctx, pageID, before.Msg.Plugin, key, origin, before.Msg.UpdatedAtMs != 0, before.Msg.BackendAccess, before.Msg.MaxBytes)
	if err != nil || value == "" {
		return false, err
	}
	req.ExpectedUpdatedAtMs = before.Msg.UpdatedAtMs
	req.Value = &value
	if _, err := pages.Credential(ctx, connect.NewRequest(req)); err != nil {
		if connect.CodeOf(err) == connect.CodeFailedPrecondition {
			return false, errors.New("the plugin or credential changed. Open the editor again")
		}
		return false, errors.New("could not save the credential in Keychain")
	}
	return true, nil
}

// ConfigureArtifactCredential uses the same native sheet. The daemon
// verifies the actual file before prompting and again on submission.
func (s *DaemonService) ConfigureArtifactCredential(ctx context.Context, pageID, path, artifactID, documentID, key, origin string) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	pages, err := s.windowPages(ctx)
	if err != nil {
		return false, errors.New("credential service unavailable")
	}
	page := &v1.PageRef{Page: &v1.PageRef_Html{Html: &v1.HtmlPageRef{Path: path, ArtifactId: artifactID, DocumentId: documentID}}}
	req := &v1.PageCredentialRequest{Page: page, Key: key, ServiceOrigin: origin}
	before, err := pages.Credential(ctx, connect.NewRequest(req))
	if err != nil {
		return false, errors.New("could not verify this HTML artifact")
	}
	// Quote control characters in filenames, including text direction overrides.
	owner := fmt.Sprintf("artifact %q", filepath.Base(path))
	value, err := promptCredential(ctx, pageID, owner, key, origin, before.Msg.Saved, false, before.Msg.MaxBytes)
	if err != nil || value == "" {
		return false, err
	}
	req.Revision = before.Msg.Revision
	req.Value = &value
	if _, err := pages.Credential(ctx, connect.NewRequest(req)); err != nil {
		if connect.CodeOf(err) == connect.CodeFailedPrecondition {
			return false, errors.New("the artifact or credential changed. Open the editor again")
		}
		return false, errors.New("could not save the credential in Keychain")
	}
	return true, nil
}

// windowPages is the daemon's PageService with the window's token, read at each call (a restarted
// daemon has another): a page's credential is the window's to ask for, and nothing on the socket
// is the window.
func (s *DaemonService) windowPages(ctx context.Context) (codefoundryv1connect.PageServiceClient, error) {
	if _, err := s.connect(ctx); err != nil {
		return nil, err
	}
	ep, err := s.endpoint()
	if err != nil {
		return nil, err
	}
	return client.NewLoopback(ep.BaseURL, ep.Token).Page, nil
}

func promptCredential(ctx context.Context, pageID, owner, key, origin string, replace, backend bool, maxBytes int32) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	warning := ""
	if origin != "" {
		if !proxyfetch.ValidOrigin(origin) {
			return "", errors.New("use an HTTPS service origin without a path")
		}
		warning = "Allow JSON requests to any path on this service?\n\n" + origin + "\n\nThis service will receive the token. Only continue if you trust it."
	}
	id, name, k := C.CString(pageID), C.CString(owner), C.CString(key)
	notice := C.CString(warning)
	defer C.free(unsafe.Pointer(notice))
	defer C.free(unsafe.Pointer(id))
	defer C.free(unsafe.Pointer(name))
	defer C.free(unsafe.Pointer(k))
	ch := make(chan string, 1)
	token := C.uintptr_t(cgo.NewHandle(ch))
	C.cfEditCredential(token, id, name, k, notice, C.bool(replace), C.bool(backend), C.bool(origin != ""), C.int(maxBytes))
	select {
	case <-ctx.Done():
		C.cfCancelCredential(token)
		return "", ctx.Err()
	case value := <-ch:
		if origin != "" && value != "" && !proxyfetch.ValidBearer(value) {
			return "", errors.New("enter a bearer token without spaces or a prefix")
		}
		return value, ctx.Err()
	}
}

//export cfCredentialResult
func cfCredentialResult(token C.uintptr_t, value *C.char, size C.int) {
	h := cgo.Handle(token)
	defer h.Delete()
	var result string
	if value != nil && size > 0 {
		result = C.GoStringN(value, size)
	}
	h.Value().(chan string) <- result
}
