package main

import (
	"sync"
	"time"
)

// EventTakePaste asks the window to get ready for a paste: a dialog that is closing gives the
// keyboard back first, and the composer that dictation goes to takes it when something else of its
// thread has it, such as its terminal (takePaste in frontend/src/stores/dictation.ts). The answer is
// AppService.TakesPaste.
const EventTakePaste = "dictation:take-paste"

// windowPasteWait bounds the wait for the answer; the window's own waits are shorter.
const windowPasteWait = time.Second

// windowPaste asks, one at a time.
type windowPaste struct {
	emit func()
	wait time.Duration

	asking sync.Mutex
	mu     sync.Mutex
	answer chan bool
}

// ask reports whether a paste into the window lands in something that takes text.
func (w *windowPaste) ask() bool {
	w.asking.Lock()
	defer w.asking.Unlock()
	answer := make(chan bool, 1)
	w.mu.Lock()
	w.answer = answer
	w.mu.Unlock()
	w.emit()
	select {
	case takes := <-answer:
		return takes
	case <-time.After(w.wait):
		return false
	}
}

func (w *windowPaste) answered(takes bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.answer != nil {
		w.answer <- takes
		w.answer = nil
	}
}
