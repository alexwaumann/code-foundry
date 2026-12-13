package main

/*
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
extern void cfEditCredential(uintptr_t token, const char *pageID, const char *plugin, const char *key, bool replace, bool backend, int maxBytes);
extern void cfCancelCredential(uintptr_t token);
*/
import "C"

import (
	"context"
	"errors"
	"runtime/cgo"
	"time"
	"unsafe"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// ConfigurePageCredential opens a secure sheet for the mounted document.
// Only an accepted/cancelled result crosses the Wails bridge.
func (s *DaemonService) ConfigurePageCredential(ctx context.Context, pageID, instance, binding, key string) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	c, err := s.connect(ctx)
	if err != nil {
		return false, errors.New("credential service unavailable")
	}
	req := &v1.PageCredentialRequest{Instance: instance, Binding: binding, Key: key}
	before, err := c.Plugin.PageCredential(ctx, connect.NewRequest(req))
	if err != nil {
		return false, errors.New("could not verify the plugin credential")
	}
	value, err := promptCredential(ctx, pageID, key, before.Msg)
	if err != nil || value == "" {
		return false, err
	}
	req.ExpectedUpdatedAtMs = before.Msg.UpdatedAtMs
	req.Value = &value
	if _, err := c.Plugin.PageCredential(ctx, connect.NewRequest(req)); err != nil {
		if connect.CodeOf(err) == connect.CodeFailedPrecondition {
			return false, errors.New("the plugin or credential changed. Open the editor again")
		}
		return false, errors.New("could not save the credential in Keychain")
	}
	return true, nil
}

func promptCredential(ctx context.Context, pageID, key string, info *v1.PageCredentialResponse) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	id, name, k := C.CString(pageID), C.CString(info.Plugin), C.CString(key)
	defer C.free(unsafe.Pointer(id))
	defer C.free(unsafe.Pointer(name))
	defer C.free(unsafe.Pointer(k))
	ch := make(chan string, 1)
	token := C.uintptr_t(cgo.NewHandle(ch))
	C.cfEditCredential(token, id, name, k, C.bool(info.UpdatedAtMs != 0), C.bool(info.BackendAccess), C.int(info.MaxBytes))
	select {
	case <-ctx.Done():
		C.cfCancelCredential(token)
		return "", ctx.Err()
	case value := <-ch:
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
