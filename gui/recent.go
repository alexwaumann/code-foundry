package main

import (
	"context"
	"log/slog"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// The recent dictations (docs/notes/dictation-recent.md): a dictation that landed in the wrong
// place, or nowhere, can be had again. They are in this process's memory and nowhere else: not on
// disk, not in a log, and the daemon has none of them. Only the picker's page is ever sent them.

// recentMost is how many are kept.
const recentMost = 20

// ownAppName is what the picker calls the app for what was dictated into its composers.
const ownAppName = "Code Foundry"

// recentFate is what became of a dictation. The picker's page reads it (src/picker/model.ts).
type recentFate string

const (
	fatePasted recentFate = "pasted" // it went into the app
	fateCopied recentFate = "copied" // left on the clipboard, for one of clipboardReason's reasons
	fateLost   recentFate = "lost"   // something other than the user ended it, so it went nowhere
)

// recentDictation is one of them.
type recentDictation struct {
	ID   uint64
	Text string
	// At is when it ended, Length how long it was spoken for.
	At     time.Time
	Length time.Duration
	// App is the app it went to, or was meant for.
	App  string
	Fate recentFate
}

// recentDictations is the list, newest first. Safe from any goroutine.
type recentDictations struct {
	mu   sync.Mutex
	on   bool
	next uint64
	list []recentDictation
	subs []func()
}

// onChange has fn called after every change, on the goroutine that made it. For a menu or a page
// that shows the list. Before the first dictation only.
func (r *recentDictations) onChange(fn func()) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.subs = append(r.subs, fn)
}

// setOn follows dictation.enabled: turned off, they are gone, and what still arrives is not kept.
func (r *recentDictations) setOn(on bool) {
	r.mu.Lock()
	r.on = on
	had := len(r.list) > 0
	if !on {
		clear(r.list) // the words, not only the count
		r.list = nil
	}
	subs := r.subs
	r.mu.Unlock()
	if !on && had {
		for _, fn := range subs {
			fn()
		}
	}
}

// add keeps d as the newest, under an ID of its own.
func (r *recentDictations) add(d recentDictation) {
	r.mu.Lock()
	if !r.on || d.Text == "" {
		r.mu.Unlock()
		return
	}
	r.next++
	d.ID = r.next
	r.list = slices.Insert(r.list, 0, d)
	if len(r.list) > recentMost {
		clear(r.list[recentMost:])
		r.list = r.list[:recentMost]
	}
	subs := r.subs
	r.mu.Unlock()
	for _, fn := range subs {
		fn()
	}
}

// all is a copy of the list, newest first.
func (r *recentDictations) all() []recentDictation {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.list)
}

func (r *recentDictations) newest() (recentDictation, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.list) == 0 {
		return recentDictation{}, false
	}
	return r.list[0], true
}

func (r *recentDictations) get(id uint64) (recentDictation, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, d := range r.list {
		if d.ID == id {
			return d, true
		}
	}
	return recentDictation{}, false
}

// cliClientID is the DictationSession.client_id of dictation.start: a script's session, whose
// words nobody put anywhere.
const cliClientID = "cli"

// composerDictations keeps what is dictated into the app's composers. The window runs those
// sessions and puts their words in, so the host does not have them: it reads the session's stream
// beside the window, with the token every client of the daemon has
// (docs/notes/dictation-session-private.md). A dictation watcher's observer.
type composerDictations struct {
	recent *recentDictations
	log    *slog.Logger

	mu      sync.Mutex
	ctx     context.Context
	session *composerSession // the last one seen
}

type composerSession struct {
	id      string
	dropped atomic.Bool // the user discarded it
}

func newComposerDictations(ctx context.Context, recent *recentDictations, log *slog.Logger) *composerDictations {
	return &composerDictations{recent: recent, log: log, ctx: ctx}
}

func (c *composerDictations) observe(conn dictationConn, s *v1.DictationSnapshot) {
	c.recent.setOn(s.GetEnabled())
	id := composerSessionID(s)
	c.mu.Lock()
	defer c.mu.Unlock()
	if id == "" || c.session != nil && c.session.id == id {
		return
	}
	sess := &composerSession{id: id}
	c.session = sess
	go c.follow(conn, sess, time.Now())
}

func (c *composerDictations) lost() {}

// composerSessionID is the open session if a composer has it, else "".
func composerSessionID(s *v1.DictationSnapshot) string {
	if s.GetState() != v1.DictationState_DICTATION_STATE_LISTENING {
		return ""
	}
	if client := s.GetSession().GetClientId(); client == overlayClientID || client == cliClientID {
		return ""
	}
	return s.GetSession().GetId()
}

// follow keeps the session's words once it has ended.
func (c *composerDictations) follow(conn dictationConn, sess *composerSession, began time.Time) {
	stream, err := followSession(c.ctx, conn, sess.id)
	if err != nil {
		c.log.Warn("dictation: follow a composer's session", "err", err)
		return
	}
	<-stream.ended
	if c.ctx.Err() != nil || sess.dropped.Load() {
		return
	}
	phrases, last := stream.collected()
	c.recent.add(recentDictation{Text: joinPhrases(phrases), At: time.Now(), Length: last.Sub(began), App: ownAppName, Fate: fatePasted})
}

// drop forgets the composer's session that a hold of the hold key opened: the user discarded it.
// other is the session that was open before the hold, which it did not open.
func (c *composerDictations) drop(other string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.session != nil && c.session.id != other {
		c.session.dropped.Store(true)
	}
}

// dictationObservers tells each of them, in order.
type dictationObservers []holdObserver

func (o dictationObservers) observe(conn dictationConn, s *v1.DictationSnapshot) {
	for _, x := range o {
		x.observe(conn, s)
	}
}

func (o dictationObservers) lost() {
	for _, x := range o {
		x.lost()
	}
}
