// Package coreml runs the clean-up model (package cleanup) with Core ML, on the CPU. Every
// call into Core ML for a model is made by one goroutine locked to its OS thread; Run hands
// it work and waits no longer than its context allows.
package coreml

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework CoreML -framework Foundation
#include <stdlib.h>
#include "tagger.h"
*/
import "C"

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"unsafe"

	"github.com/alexwaumann/code-foundry/internal/dictate/cleanup"
)

// compiledDir is what Core ML made of the package for this Mac, beside it: it is compiled
// once, not at every load.
const compiledDir = "compiled.mlmodelc"

var errClosed = errors.New("the clean-up model is closed")

// tagger is the MLModel; only the goroutine that owns it uses it.
type tagger = unsafe.Pointer

// Model is a loaded model. Its zero value is not usable; call Open.
type Model struct {
	reqs chan func(tagger)
	quit chan struct{} // closed by Close
	once sync.Once
}

var _ cleanup.Model = (*Model)(nil)

// Open loads the model of a folder, compiling it first if that has not been done. It
// blocks; a compilation takes some hundred milliseconds.
func Open(dir string) (*Model, error) {
	m := &Model{reqs: make(chan func(tagger)), quit: make(chan struct{})}
	loaded := make(chan error)
	go m.run(dir, loaded)
	if err := <-loaded; err != nil {
		return nil, err
	}
	return m, nil
}

func (m *Model) run(dir string, loaded chan<- error) {
	runtime.LockOSThread() // never unlocked: the thread ends with the goroutine
	t, err := open(dir)
	loaded <- err
	if err != nil {
		return
	}
	defer C.cf_tagger_release(t)
	for {
		select {
		case f := <-m.reqs:
			f(t)
		case <-m.quit:
			return
		}
	}
}

func open(dir string) (tagger, error) {
	compiled := filepath.Join(dir, compiledDir)
	if _, err := os.Stat(compiled); err == nil {
		if t, err := load(compiled); err == nil {
			return t, nil
		}
		// Another macOS may not take what this one compiled, and a copy may be damaged.
		if err := os.RemoveAll(compiled); err != nil {
			return nil, fmt.Errorf("remove the compiled clean-up model: %w", err)
		}
	}
	if err := compile(filepath.Join(dir, cleanup.PackageDir), compiled); err != nil {
		return nil, err
	}
	return load(compiled)
}

func compile(pkg, compiled string) error {
	from, to := C.CString(pkg), C.CString(compiled)
	defer C.free(unsafe.Pointer(from))
	defer C.free(unsafe.Pointer(to))
	var msg *C.char
	if !C.cf_tagger_compile(from, to, &msg) {
		return fmt.Errorf("compile the clean-up model: %w", takeError(msg))
	}
	return nil
}

func load(compiled string) (tagger, error) {
	path := C.CString(compiled)
	defer C.free(unsafe.Pointer(path))
	var msg *C.char
	t := C.cf_tagger_load(path, &msg)
	if t == nil {
		return nil, fmt.Errorf("load the clean-up model: %w", takeError(msg))
	}
	return t, nil
}

func takeError(msg *C.char) error {
	defer C.free(unsafe.Pointer(msg))
	return errors.New(C.GoString(msg))
}

type answer struct {
	heads [5][]float32
	err   error
}

// Run implements cleanup.Model. When ctx ends first it returns at once; a run under way
// goes on by itself, and the next one waits for it.
func (m *Model) Run(ctx context.Context, ids []int32) ([5][]float32, error) {
	done := make(chan answer, 1)
	select {
	case m.reqs <- func(t tagger) { done <- predict(t, ids) }:
	case <-m.quit:
		return [5][]float32{}, errClosed
	case <-ctx.Done():
		return [5][]float32{}, ctx.Err()
	}
	select {
	case a := <-done:
		return a.heads, a.err
	case <-ctx.Done():
		return [5][]float32{}, ctx.Err()
	}
}

func predict(t tagger, ids []int32) answer {
	if len(ids) == 0 {
		return answer{err: errors.New("the clean-up model was given no words")}
	}
	var a answer
	var heads [5]*C.float
	var widths [5]C.int
	var pin runtime.Pinner
	defer pin.Unpin()
	for i, w := range cleanup.HeadWidths {
		a.heads[i] = make([]float32, len(ids)*w)
		pin.Pin(&a.heads[i][0])
		heads[i], widths[i] = (*C.float)(&a.heads[i][0]), C.int(w)
	}
	var msg *C.char
	if !C.cf_tagger_run(t, (*C.int32_t)(&ids[0]), C.int(len(ids)), &heads[0], &widths[0], &msg) {
		a.err = fmt.Errorf("run the clean-up model: %w", takeError(msg))
	}
	return a
}

// Close frees the model, after the run under way if there is one. It does not wait.
func (m *Model) Close() { m.once.Do(func() { close(m.quit) }) }
