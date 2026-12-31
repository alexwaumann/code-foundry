package gh

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
)

// restCall is one REST write a fakeWriter received.
type restCall struct {
	method, path string
	body         any
}

// fakeWriter is a fakeRunner that also sends REST writes (RESTWriter): it records them
// and answers with answer (nil: 204 No Content).
type fakeWriter struct {
	*fakeRunner
	mu     sync.Mutex
	writes []restCall
	answer func(method, path string) error
	// body, when set, is what GitHub answers a write that answer let through.
	body func(method, path string, body any) any
}

func (w *fakeWriter) RESTWrite(_ context.Context, method, path string, body any) (json.RawMessage, error) {
	w.mu.Lock()
	w.writes = append(w.writes, restCall{method, path, body})
	answer, respond := w.answer, w.body
	w.mu.Unlock()
	if answer != nil {
		if err := answer(method, path); err != nil {
			return nil, err
		}
	}
	if respond != nil {
		return json.Marshal(respond(method, path, body))
	}
	return nil, nil
}

func (w *fakeWriter) calls() []restCall {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]restCall(nil), w.writes...)
}

func (w *fakeWriter) setAnswer(f func(method, path string) error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.answer = f
}

// deletesBranches has w's branch deletes happen on g.
func (w *fakeWriter) deletesBranches(g *fakeGitHub) {
	w.setAnswer(func(_, path string) error {
		slug, branch, _ := strings.Cut(strings.TrimPrefix(path, "repos/"), "/git/refs/heads/")
		g.deleteBranch(slug, branch)
		return nil
	})
}
