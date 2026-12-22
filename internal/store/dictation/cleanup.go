package dictation

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/dictate"
)

// The clean-up model (docs/notes/dictation-cleanup-model.md) is a second, small download that
// nobody asks for: it comes by itself once Whisper is there and dictation.clean_up is on, and
// the engine is told where it is. Without it, or when it fails, dictation goes on with the
// rules alone, so its failures are logged and shown nowhere.

// cleanUpRetry is the wait after each failed download in a row; the last one repeats.
var cleanUpRetry = [...]time.Duration{time.Minute, 10 * time.Minute, time.Hour}

// phraseWait bounds how long a session's end waits for one phrase to be written, once the
// engine has handed it over: more than CleanUpWait, so a late model costs its own answer
// and never the words.
const phraseWait = 2 * dictate.CleanUpWait

// cleanUp is what the store knows of the clean-up model. Store.mu guards it.
type cleanUp struct {
	onDisk   bool
	dl       *download
	failures int
	retry    Timer
	// eng was told that the model is in dir.
	eng Engine
	dir string
}

// cleanUpDir is where the clean-up model is unpacked. The name has its version, so another
// version is another folder.
func (s *Store) cleanUpDir() string {
	return strings.TrimSuffix(s.cleanUpZip(), filepath.Ext(s.cleanUpZip()))
}

func (s *Store) cleanUpZip() string { return filepath.Join(s.opts.Dir, s.opts.CleanUpModel.Name) }

// cleanUpOnDisk reports whether the model is unpacked: its folder only has this name once it is
// whole.
func (s *Store) cleanUpOnDisk() bool {
	if s.opts.CleanUpModel.Name == "" {
		return false
	}
	fi, err := os.Stat(s.cleanUpDir())
	return err == nil && fi.IsDir()
}

// reconcileCleanUp downloads the clean-up model when it is wanted and missing, and tells the
// engine what it should use. The supervisor calls it.
func (s *Store) reconcileCleanUp() {
	if s.opts.CleanUpModel.Name == "" {
		return
	}
	s.mu.Lock()
	c := &s.cleanUp
	wanted := s.enabled && s.onDisk && s.dl == nil && s.prefs.Spoken.CleanUp && s.ctx.Err() == nil
	switch {
	case !wanted && c.dl != nil:
		c.dl.cancel()
	case wanted && !c.onDisk && c.dl == nil && c.retry == nil:
		ctx, cancel := context.WithCancel(s.ctx)
		dl := &download{cancel: cancel, done: make(chan struct{})}
		c.dl = dl
		s.wg.Go(func() { s.downloadCleanUp(ctx, dl) })
	}
	dir := ""
	if wanted && c.onDisk {
		dir = s.cleanUpDir()
	}
	eng := s.eng
	told := ""
	if c.eng == eng {
		told = c.dir
	}
	if eng == nil || told == dir {
		s.mu.Unlock()
		return
	}
	c.eng, c.dir = eng, dir
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(s.ctx, callTimeout)
	defer cancel()
	if err := eng.Call(ctx, dictate.MethodCleanUpModel, dictate.CleanUpModelParams{Dir: dir}, nil); err != nil {
		s.log.Warn("the clean-up model was not handed over", "err", err)
	}
}

func (s *Store) downloadCleanUp(ctx context.Context, dl *download) {
	defer dl.cancel()
	m := s.opts.CleanUpModel
	s.log.Info("downloading the clean-up model", "model", m.Name, "bytes", m.Size)
	f := fetcher{client: s.opts.Client, gh: s.opts.Gh, log: s.log, now: s.clock.Now}
	source, err := f.fetch(ctx, m.Model, s.cleanUpZip())
	if err == nil {
		err = install(s.cleanUpZip(), m.Root, s.cleanUpDir())
	}
	s.mu.Lock()
	c := &s.cleanUp
	c.dl = nil
	switch {
	case err == nil:
		c.onDisk, c.failures = true, 0
		s.log.Info("clean-up model downloaded", "source", source)
	case ctx.Err() != nil:
		s.log.Info("clean-up model download cancelled")
	default:
		wait := cleanUpRetry[min(c.failures, len(cleanUpRetry)-1)]
		c.failures++
		s.log.Warn("clean-up model download failed", "err", err, "retry_in", wait)
		c.retry = s.clock.AfterFunc(wait, func() {
			s.mu.Lock()
			c.retry = nil
			s.mu.Unlock()
			s.poke()
		})
	}
	close(dl.done)
	s.mu.Unlock()
	s.poke()
}

// removeCleanUp cancels a download and deletes the model and what a download left. The engine
// has been stopped.
func (s *Store) removeCleanUp() error {
	if s.opts.CleanUpModel.Name == "" {
		return nil
	}
	s.mu.Lock()
	c := &s.cleanUp
	dl := c.dl
	if c.retry != nil {
		c.retry.Stop()
	}
	c.retry, c.failures = nil, 0
	s.mu.Unlock()
	if dl != nil {
		dl.cancel()
		<-dl.done
	}
	s.mu.Lock()
	c.onDisk = false
	s.mu.Unlock()
	return errors.Join(
		os.RemoveAll(s.cleanUpDir()), os.RemoveAll(s.cleanUpDir()+partSuffix),
		os.RemoveAll(s.cleanUpZip()), os.RemoveAll(s.cleanUpZip()+partSuffix),
	)
}

// cleanUpModelLocked asks the engine to clean up a phrase, nil when it has no model for it.
func (s *Store) cleanUpModelLocked() dictate.CleanUpModel {
	eng := s.eng
	if eng == nil || s.cleanUp.eng != eng || s.cleanUp.dir == "" {
		return nil
	}
	return func(ctx context.Context, phrase string, terms []string) (string, bool) {
		var res dictate.CleanUpResult
		if err := eng.Call(ctx, dictate.MethodCleanUp, dictate.CleanUpParams{Text: phrase, Terms: terms}, &res); err != nil {
			s.log.Info("dictation phrase not cleaned up", "chars", len(phrase), "err", err)
			return "", false
		}
		return res.Text, true
	}
}
