package dictation

import (
	"context"
	"time"

	"github.com/alexwaumann/code-foundry/internal/dictate"
)

// Place is where a session's words go, for the names to expect. Both are "" outside the app.
type Place struct {
	// ThreadID is the thread whose composer it is, ProjectID the project of a composer that has
	// no thread yet.
	ThreadID, ProjectID string
}

// namesWait bounds looking a project's names up. The first phrase takes about a second, and names
// that come after it still prime the next.
const namesWait = 10 * time.Second

// sendNames tells the engine the names of the project a session's words go to. It runs beside the
// session: a press never waits for it.
func (s *Store) sendNames(eng Engine, sessionID string, at Place) {
	ctx, cancel := context.WithTimeout(s.ctx, namesWait)
	defer cancel()
	names := s.opts.Names(ctx, at)
	if len(names) == 0 {
		return
	}
	if err := eng.Notify(dictate.MethodNames, dictate.NamesParams{Session: sessionID, Names: names}); err != nil {
		s.log.Debug("dictation names not sent", "err", err)
		return
	}
	s.log.Debug("dictation names sent", "names", len(names))
}
