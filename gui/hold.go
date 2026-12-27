package main

import (
	"context"
	"log/slog"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// The hold key: hold Option, speak, release, and the text lands. Or double-tap it, speak, and
// tap it again, which is the same run with another end. One path, two destinations. With Code
// Foundry in front and a composer to dictate into, the window runs the session through
// dictation.hold-key, exactly as its mic does. Anywhere else (another text field of the window, or
// with dictation.anywhere on another app) the host opens a "system" session itself, collects
// the phrases and pastes once.
//
// Nothing here may hold up the tap, or the next key: the service's loop only reads events
// and hands out work. A run per hold talks to the daemon, and one goroutine pastes.

const (
	// holdToneDelay is how long after the press the start tone waits, so a press cancelled
	// by a shortcut stays silent. ⌥⇧V is the one everybody has (pastelast.go), and typed as a
	// chord its Shift comes within about 100 ms.
	holdToneDelay = 120 * time.Millisecond
	// chordStopWait is how long after a cancelled hold its session may still show as open.
	chordStopWait = time.Second
	// chordKeysWait bounds the wait for the chord's own keys to come up before a paste: an app
	// that reads the keyboard itself would take Cmd+V with them held for another chord.
	chordKeysWait = time.Second
	// holdFlushWait bounds the wait for a released session's end (the daemon's own bound is
	// 2.2 s, the tail and the flush): after it, what arrived is pasted.
	holdFlushWait = 3 * time.Second
	// holdTrustPoll is how often the host looks at the grant while it needs to know: not
	// granted yet, or a new tap that has heard nothing so far.
	holdTrustPoll = time.Second
	// holdTrustRecheck is how often it looks once all is well, to notice a revoked grant.
	holdTrustRecheck = 5 * time.Second
	// windowStartWait is how long the window has to open its session for a hands-free
	// dictation, once the model is loaded. After it, there is none to wait for.
	windowStartWait = 3 * time.Second
	// tapSilentChecks is how many checks in a row must find keys the tap did not hear.
	tapSilentChecks = 3

	// The phases of dictation.hold-key (command.DictationHold*; the host does not link the
	// command package, which brings every store with it).
	holdPhasePress   = "press"
	holdPhaseRelease = "release"
	holdPhaseDiscard = "discard"

	// holdLowerAudio is dictation.other_audio's value that lowers the audio.
	holdLowerAudio = "lower"
)

// holdRoute is where a press of the hold key goes.
type holdRoute int

const (
	routeNowhere  holdRoute = iota
	routeComposer           // the window's composer, through dictation.hold-key
	routeSystem             // a "system" session, pasted by the host
)

func (r holdRoute) String() string {
	switch r {
	case routeComposer:
		return "composer"
	case routeSystem:
		return "system"
	}
	return "nowhere"
}

// holdFacts is what routing reads at the press.
type holdFacts struct {
	// Usable: a session can start: dictation on, a model, no failed engine, the microphone
	// not denied.
	Usable bool
	// Anywhere is dictation.anywhere.
	Anywhere bool
	// OwnApp: Code Foundry is the app in front.
	OwnApp bool
	// ComposerTarget: the window has a composer dictation.toggle would pick.
	ComposerTarget bool
	// FieldTarget: a text field of the window outside every composer has the keyboard.
	FieldTarget bool
	// Asked: the user asked for it in the menu, so it goes somewhere even where a key would do
	// nothing: with nothing in the window to take the words, they are for wherever the user is
	// when it ends, or the clipboard.
	Asked bool
}

// routeHold is the routing rule. In Code Foundry the window says where a hold goes: into a
// composer (its own, or the one of the thread the keyboard is in, when that is on screen),
// into another text field that has the keyboard (a note's, a setting's), where the words
// are pasted as in any other app, or nowhere (a terminal that belongs to no thread on
// screen, a page with nothing to take them), and then the hold does nothing at all: no
// sound, no overlay, no microphone. dictation.anywhere is about other apps only.
func routeHold(f holdFacts) holdRoute {
	switch {
	case !f.Usable:
		return routeNowhere
	case f.OwnApp && f.ComposerTarget:
		return routeComposer
	case f.OwnApp && (f.FieldTarget || f.Asked):
		return routeSystem
	case f.OwnApp:
		return routeNowhere
	case f.Anywhere:
		return routeSystem
	}
	return routeNowhere
}

// dictationUsable reads holdFacts.Usable from a snapshot.
func dictationUsable(s *v1.DictationSnapshot) bool {
	if !s.GetEnabled() || !s.GetModel().GetDownloaded() || s.GetMicDenied() {
		return false
	}
	switch s.GetState() {
	case v1.DictationState_DICTATION_STATE_READY, v1.DictationState_DICTATION_STATE_UNLOADED,
		v1.DictationState_DICTATION_STATE_LOADING, v1.DictationState_DICTATION_STATE_LISTENING:
		return true
	}
	return false
}

// accessibilityListName is what System Settings calls the Accessibility grants. macOS 27
// renamed the list.
func accessibilityListName(atLeast27 bool) string {
	if atLeast27 {
		return "Device Control and Data Access"
	}
	return "Accessibility"
}

// holdTone is one of the two sounds.
type holdTone int

const (
	toneStart holdTone = iota
	toneStop
)

// altListener is a running event tap (altTap; a fake in tests). Events closes when macOS
// ends it or after Stop.
type altListener interface {
	Events() <-chan altEvent
	Stop()
	// TakeEscape keeps an Escape from the app in front from the tap's time `from` on, until
	// LeaveEscape. The Escape still arrives on Events. Both return at once.
	TakeEscape(from time.Duration)
	LeaveEscape()
}

// holdOS is what the hold key asks of macOS (macHoldOS; a fake in tests).
type holdOS interface {
	// frontmost is the app in front.
	frontmost() frontApp
	// secureInput reports whether secure event input is on.
	secureInput() bool
	// trusted is AXIsProcessTrusted. It never prompts.
	trusted() bool
	// keyAge is how long ago anyone in this login session pressed a key. It needs no grant.
	keyAge() time.Duration
	// startTap makes a tap. Only called with the grant.
	startTap() (altListener, error)
	// playTone plays a sound at volume percent. It returns at once.
	playTone(t holdTone, volume int)
	// passwordField reports whether the focused element of app pid is a password field. It
	// waits on the app, bounded, so never on the service's loop.
	passwordField(pid int) bool
	// charBeforeCaret is the character before the caret in app pid: false with text selected
	// or when the app does not say. It waits on the app, bounded, so only the paste calls it.
	charBeforeCaret(pid int) (rune, bool)
	// lowerAudio lowers the default output once `after` has passed, until released closes.
	// It returns at once.
	lowerAudio(after time.Duration, released <-chan struct{})
	// pasteboard is a fresh pasteHost; copyText and typeText the other two ways text lands.
	pasteboard() pasteHost
	copyText(text string) error
	typeText(text string) error
	// pasteHere is a pasteHost whose Post pastes into our own window, which needs no grant.
	pasteHere() pasteHost
	// modifiersDown reports whether a modifier key is held. It needs no grant.
	modifiersDown() bool
}

// tapWatch tells a tap that hears nothing from one with nothing to hear. A tap can be
// created and enabled and still get no events (notes). The login session's counter of the
// last key press needs no grant, so keys it saw that the tap did not are the evidence. Only
// a tap that has never heard anything is suspect, and keys under secure input do not count,
// as those are hidden from every tap.
type tapWatch struct {
	since  time.Time // keys before this say nothing
	heard  bool
	missed int
}

func (w *tapWatch) observe(now time.Time, keyAge time.Duration, secure bool) {
	if w.heard {
		return
	}
	if !secure && now.Add(-keyAge).After(w.since) {
		w.missed++
	}
	w.since = now
}

func (w *tapWatch) silent() bool { return !w.heard && w.missed >= tapSilentChecks }

// holdUpdate is what the dictation watcher saw: a snapshot on a connection, or (both nil)
// the stream's end.
type holdUpdate struct {
	conn dictationConn
	snap *v1.DictationSnapshot
}

// holdHow is how a dictation ended.
type holdHow int

const (
	endDiscarded holdHow = iota // dropped
	endCounted                  // the keys ended it: what it heard lands
	endGone                     // its session ended first: what it heard lands, and there is nothing to stop
)

// holdEnd is how a dictation ended.
type holdEnd struct {
	how holdHow
	// here is what routing reads now, set when a tap ended a hands-free dictation.
	here *holdFacts
	// missed: discarded, but not by the user (altReport.Missed), so the words are kept.
	missed bool
}

// holdRun is one dictation of the hold key, from the key going down to its session's end.
type holdRun struct {
	conn  dictationConn
	facts holdFacts
	// sounds is the volume to play at, 0 for none.
	sounds int
	// lower: dictation.other_audio says to lower the audio. decided closes when the keeper
	// decides how the hold ends.
	lower   bool
	decided chan struct{}
	// other is the session open at the press, which gives way to a system session.
	other string
	prev  *holdRun
	// tap is what heard the press, at start on its clock.
	tap   altListener
	start time.Duration

	// route is where it goes (a holdRoute), once runHold has looked.
	route atomic.Int32
	// locked closes when it goes on hands-free. handsFree says the same and window follows
	// the window's session from then on; both are the keeper's.
	locked    chan struct{}
	handsFree bool
	window    windowSession

	// over: the keeper decided how it ends. A tone not yet played then stays silent, and mu
	// keeps the Escape from being taken after it was left.
	mu   sync.Mutex
	over atomic.Bool
	// The Escape, all under mu: escapeFrom is when it starts to cancel this run, on the tap's
	// clock, menuOpen says that it is our open menu's for now, and escapeTaken that the tap keeps it
	// from the app in front.
	escapeFrom  time.Duration
	menuOpen    bool
	escapeTaken bool
	// released is the session a system hold released, for the next press to cut its tail.
	released atomic.Pointer[string]
	// secret gets whether a password field had the keyboard at the press. runHold's alone.
	secret <-chan bool
	// end says how it ended. Buffered, sent once.
	end  chan holdEnd
	done chan struct{}
}

// windowSession tells from the snapshots when the session a window runs for a hands-free
// dictation has ended by itself: silence, an engine failure, its own stop button, a sent
// prompt. The host never learns the session's id, so it is the first one open.
type windowSession struct {
	since time.Time // when it locked, or was last seen loading
	other string    // the session open at the press, which is on its way out
	id    string
}

// ended takes a look at the snapshot.
func (w *windowSession) ended(now time.Time, s *v1.DictationSnapshot) bool {
	open := ""
	switch s.GetState() {
	case v1.DictationState_DICTATION_STATE_LISTENING:
		if !s.GetSession().GetStopping() {
			open = s.GetSession().GetId()
		}
	case v1.DictationState_DICTATION_STATE_LOADING:
		w.since = now
	}
	if w.id != "" {
		return open != w.id
	}
	late := now.Sub(w.since) >= windowStartWait
	if open != "" && (open != w.other || late) { // the window keeps a session it already had
		w.id = open
		return false
	}
	return late
}

// pasteJob is the text of a counted hold on its way to the app it was meant for: the one in
// front when the hold key was pressed, or tapped to end a hands-free dictation.
type pasteJob struct {
	text    string
	pressed frontApp
	// length is how long it was spoken for.
	length time.Duration
	// again: it is a recent dictation, pasted once more.
	again bool
	// secret: it may be a password (startedSecret, endedSecret), so it is not kept.
	secret bool
}

// chordAsk is the chord of paste last going down: free gets whether it may do anything.
type chordAsk struct {
	at   time.Duration
	free chan bool
}

// continuation is what the next dictation may join: the text landed last, while nobody has
// touched anything since (inputs still reads revision) and the same app is in front.
type continuation struct {
	revision uint64
	pid      int
	inserted string
}

// countsAsInput says the user may have moved the caret: a key, a click, or a gap in what the
// tap saw. The hold key's own events are flags events, which do not count.
func countsAsInput(ev altEvent) bool { return ev.Kind != altEventFlags || ev.Dropped > 0 }

// holdService runs the hold key. The fields from conn down belong to the goroutine in run;
// tests call update, event and check from theirs.
type holdService struct {
	os  holdOS
	log *slog.Logger
	// listName and executable go into the report as they are.
	listName, executable string
	// selfPID tells our own app from the others in front.
	selfPID int
	// after runs f after d. flushWait, pasteWait: the waits, shortened by tests.
	after     func(d time.Duration, f func())
	flushWait time.Duration
	pasteWait func(time.Duration)
	// recent keeps what lands; composers keeps what the window's sessions hear.
	recent    *recentDictations
	composers *composerDictations
	// beforePaste gives the keyboard back to the app in front, if a panel of ours has it.
	beforePaste func()

	chords  chan chordAsk
	asks    chan func() // the menu's (hold_menu.go)
	updates chan holdUpdate
	pastes  chan pasteJob
	// overs gets each run that finished without being told to.
	overs chan *holdRun
	ctx   context.Context // set by run; a background context in tests
	// inputs counts what ends a continuation; continued belongs to the paste goroutine.
	inputs    atomic.Uint64
	continued *continuation

	conn    dictationConn
	snap    *v1.DictationSnapshot
	hold    altHold
	current *holdRun
	last    *holdRun
	// dropped is the last hold discarded, at droppedAt.
	dropped   *holdRun
	droppedAt time.Time

	paused bool // the user paused the hold key: no tap
	menu   menuTime
	shown  atomic.Pointer[holdStatus]

	tap       altListener
	tapFailed bool
	watch     tapWatch
	trusted   bool
	sent      *v1.DictationAccessibility
	sentAt    time.Time
}

// newHoldService returns a service on os; run starts it.
func newHoldService(os_ holdOS, listName, executable string, log *slog.Logger) *holdService {
	return &holdService{
		os: os_, log: log, listName: listName, executable: executable, selfPID: os.Getpid(),
		after:     func(d time.Duration, f func()) { time.AfterFunc(d, f) },
		flushWait: holdFlushWait,
		pasteWait: time.Sleep,
		recent:    &recentDictations{},

		beforePaste: func() {},

		chords:  make(chan chordAsk),
		asks:    make(chan func(), 16),
		updates: make(chan holdUpdate, 1),
		pastes:  make(chan pasteJob, 8),
		overs:   make(chan *holdRun, 8),
		ctx:     context.Background(),
	}
}

// observe takes a snapshot from the dictation watcher. It never blocks: only the latest
// matters.
func (s *holdService) observe(conn dictationConn, snap *v1.DictationSnapshot) {
	u := holdUpdate{conn: conn, snap: snap}
	for {
		select {
		case s.updates <- u:
			return
		default:
		}
		select {
		case <-s.updates:
		default:
		}
	}
}

// lost says the watcher's stream ended. The tap keeps running on the daemon's last word,
// as a restart should not cost the listener, but nothing starts until it is back.
func (s *holdService) lost() { s.observe(nil, nil) }

// run is the service's loop, until ctx ends.
func (s *holdService) run(ctx context.Context) {
	s.ctx = ctx
	go s.pasteLoop(ctx)
	ticker := time.NewTicker(time.Hour)
	ticker.Stop()
	defer ticker.Stop()
	var period time.Duration
	for {
		s.publish()
		if p := s.period(); p != period {
			period = p
			if p == 0 {
				ticker.Stop()
			} else {
				ticker.Reset(p)
			}
		}
		var events <-chan altEvent
		if s.tap != nil {
			events = s.tap.Events()
		}
		select {
		case <-ctx.Done():
			s.stopTap("quitting")
			return
		case u := <-s.updates:
			s.update(u)
		case ev, ok := <-events:
			if ok {
				s.event(ev)
			} else {
				s.tapEnded()
			}
		case r := <-s.overs:
			s.runOver(r)
		case c := <-s.chords:
			c.free <- s.chord(c.at, time.Now())
		case fn := <-s.asks:
			fn()
		case now := <-ticker.C:
			s.check(now)
			s.watchWindow(now)
		}
	}
}

// period is how often check runs: not at all while dictation is off.
func (s *holdService) period() time.Duration {
	switch {
	case !s.snap.GetEnabled():
		return 0
	case s.current != nil && s.current.handsFree:
		return holdTrustPoll // for watchWindow
	case s.trusted && (s.paused || s.tap != nil && s.watch.heard):
		return holdTrustRecheck
	}
	return holdTrustPoll
}

func (s *holdService) update(u holdUpdate) {
	s.conn = u.conn
	if u.snap == nil {
		// A restarted daemon knows nothing of the last report.
		s.sent = nil
		// A hold waits for its release. Nothing else would end a hands-free dictation, and with
		// the stream gone the microphone is closed.
		if r := s.current; r != nil && r.handsFree {
			for _, r := range s.hold.interrupt("the daemon went away") {
				s.act(r)
			}
		}
		return
	}
	s.snap = u.snap
	s.hold.handsFree = u.snap.GetHandsFree()
	for _, r := range s.hold.SetMode(parseHoldKey(u.snap.GetHoldKey())) {
		s.act(r)
	}
	if !u.snap.GetEnabled() {
		s.stopTap("dictation is off")
		s.interrupt("dictation is off") // one from the menu runs without a tap
		s.trusted, s.paused = false, false
		return
	}
	now := time.Now()
	s.check(now)
	s.watchWindow(now)
}

// check looks at the grant and the tap, and tells the daemon what changed.
func (s *holdService) check(now time.Time) {
	if !s.snap.GetEnabled() {
		return
	}
	trusted := s.os.trusted()
	flipped := trusted != s.trusted
	s.trusted = trusted
	switch {
	case !trusted:
		s.stopTap("Accessibility is not granted")
		s.tapFailed = false
	case s.paused:
		s.stopTap("the user paused it")
		s.tapFailed = false
	case flipped || s.tap == nil:
		// A new one on every flip: a tap from before a grant can stay silent for good.
		s.stopTap("the grant changed")
		s.startTap(now)
	}
	if s.tap != nil {
		s.watch.observe(now, s.os.keyAge(), s.os.secureInput())
	}
	s.report(now)
}

func (s *holdService) startTap(now time.Time) {
	tap, err := s.os.startTap()
	if err != nil {
		if !s.tapFailed {
			s.log.Warn("dictation: no event tap", "err", err)
		}
		s.tapFailed = true
		return
	}
	s.log.Info("dictation: listening for the hold key")
	s.tap, s.tapFailed = tap, false
	s.watch = tapWatch{since: now}
}

// stopTap ends the listener, and a hold in progress with it.
func (s *holdService) stopTap(why string) {
	if s.tap == nil {
		return
	}
	s.interrupt(why)
	events := s.tap.Events()
	s.tap.Stop()
	s.tap = nil
	s.log.Info("dictation: stopped listening for the hold key", "why", why)
	go func() {
		for range events { // lets the pipe's reader finish
		}
	}()
}

// tapEnded: macOS ended the tap. The next check makes another.
func (s *holdService) tapEnded() {
	s.log.Warn("dictation: the event tap ended")
	s.interrupt("the event tap ended")
	s.tap.Stop()
	s.tap = nil
}

// interrupt ends what is going on, as nothing hears the keys any more: a hold is discarded, a
// hands-free dictation lands. Keys went by unseen, so nothing can continue.
func (s *holdService) interrupt(why string) {
	s.inputs.Add(1)
	for _, r := range s.hold.interrupt(why) {
		s.act(r)
	}
}

// report tells the daemon about the grant when its snapshot says otherwise. A failed report
// is tried again a recheck later.
func (s *holdService) report(now time.Time) {
	want := &v1.DictationAccessibility{
		Granted:    s.trusted,
		TapSilent:  s.trusted && (s.tapFailed || (s.tap != nil && s.watch.silent())),
		Paused:     s.paused,
		ListName:   s.listName,
		Executable: s.executable,
	}
	conn := s.conn
	if conn == nil || proto.Equal(want, s.snap.GetAccessibility()) {
		s.sent = nil
		return
	}
	if proto.Equal(want, s.sent) && now.Sub(s.sentAt) < holdTrustRecheck {
		return
	}
	s.sent, s.sentAt = want, now
	go func() {
		if err := conn.Accessibility(s.ctx, want); err != nil {
			s.log.Debug("dictation: report Accessibility", "err", err)
		}
	}()
}

// event is one event from the tap.
func (s *holdService) event(ev altEvent) {
	// A click says nothing about keys: a tap that is deaf to them can still hear the mouse.
	if !s.watch.heard && ev.Kind != altEventMouseDown {
		// Heard at last: a row offering a restart can go now, not at the next check.
		s.watch.heard = true
		s.report(time.Now())
	}
	if ev.Dropped > 0 {
		s.log.Warn("dictation: the event tap dropped events", "count", ev.Dropped)
	}
	if countsAsInput(ev) {
		s.inputs.Add(1)
	}
	if s.menu.has(ev) {
		return
	}
	for _, r := range s.hold.Step(ev) {
		s.act(r)
	}
}

func (s *holdService) act(r altReport) {
	switch r.Kind {
	case altReportStarted:
		s.begin(r.Asked)
	case altReportLocked:
		s.lock(time.Now())
	case altReportDiscarded:
		s.log.Debug("dictation: hold discarded", "why", r.Why)
		s.finish(holdEnd{how: endDiscarded, missed: r.Missed})
	case altReportCounted:
		end := holdEnd{how: endCounted}
		if c := s.current; c != nil && c.handsFree {
			s.log.Info("dictation: hands-free ended", "why", r.Why)
			if r.Why == "" {
				here := s.facts()
				end.here = &here
			}
		}
		s.finish(end)
	}
}

// facts is what routing reads from the daemon's last word.
func (s *holdService) facts() holdFacts {
	return holdFacts{
		Usable:         dictationUsable(s.snap),
		Anywhere:       s.snap.GetAnywhere(),
		ComposerTarget: s.snap.GetComposerTarget(),
		FieldTarget:    s.snap.GetFieldTarget(),
	}
}

// takeChord is the chord of paste last going down, at the tap's time at. Its Option may have
// started a hold, which it cancels as any key does; the tap does not hear this one, as no app gets
// a system hot key. False while a dictation runs: the chord then does nothing.
func (s *holdService) takeChord(at time.Duration) bool {
	ask := chordAsk{at: at, free: make(chan bool, 1)}
	select {
	case s.chords <- ask:
		return <-ask.free
	case <-s.ctx.Done():
		return false
	}
}

func (s *holdService) chord(at time.Duration, now time.Time) bool {
	s.inputs.Add(1)
	// Which key it is does not matter, as long as it is not Escape.
	for _, r := range s.hold.Step(altEvent{Kind: altEventKeyDown, At: at}) {
		s.act(r)
	}
	if s.current != nil {
		return false
	}
	open := s.openSession()
	if open == "" {
		return true
	}
	// The window's session of a hold that was just cancelled may not have ended yet.
	return s.dropped != nil && now.Sub(s.droppedAt) < chordStopWait && open != s.dropped.other
}

// pasteAgain pastes a recent dictation into the app it was asked for in, once the chord's keys are
// up. The zero app leaves it on the clipboard.
func (s *holdService) pasteAgain(text string, into frontApp) {
	for waited := time.Duration(0); waited < chordKeysWait && s.os.modifiersDown(); waited += 10 * time.Millisecond {
		s.pasteWait(10 * time.Millisecond)
	}
	select {
	case s.pastes <- pasteJob{text: text, pressed: into, again: true}:
	case <-s.ctx.Done():
	}
}

// begin hands a press, or what the menu asked for, to a run of its own.
func (s *holdService) begin(asked bool) {
	if s.conn == nil || s.snap == nil {
		s.hold.letGo()
		return
	}
	facts := s.facts()
	facts.Asked = asked
	r := &holdRun{
		conn:    s.conn,
		facts:   facts,
		other:   s.snap.GetSession().GetId(),
		prev:    s.last,
		tap:     s.tap,
		start:   s.hold.since,
		lower:   s.snap.GetOtherAudio() == holdLowerAudio,
		decided: make(chan struct{}),
		locked:  make(chan struct{}),
		end:     make(chan holdEnd, 1),
		done:    make(chan struct{}),

		escapeFrom: s.hold.since + altHoldMin,
		menuOpen:   s.menu.open,
	}
	if asked {
		r.escapeFrom = r.start // locked from its start
	}
	if s.snap.GetSounds() {
		r.sounds = clampVolume(int(s.snap.GetSoundVolume()))
	}
	s.current, s.last = r, r
	go s.runHold(r)
}

// lock tells the current run that it goes on hands-free.
func (s *holdService) lock(now time.Time) {
	if r := s.current; r != nil {
		r.handsFree = true
		r.window = windowSession{since: now, other: r.other}
		close(r.locked)
		s.escapeNow(r)
		s.log.Info("dictation: hands-free")
	}
}

// finish tells the current run how it ended. Every dictation ends here, whatever ended it, so
// this is where the audio and the Escape are given back.
func (s *holdService) finish(end holdEnd) {
	r := s.current
	if r == nil {
		return
	}
	s.current = nil
	if end.how == endDiscarded {
		s.dropped, s.droppedAt = r, time.Now()
	}
	r.mu.Lock()
	r.over.Store(true)
	r.mu.Unlock()
	s.leaveEscape(r)
	close(r.decided)
	r.end <- end
}

// takeEscape gives run r the Escape that cancels it: the app in front must not get it too,
// where it could stop a turn or close a dialog. Only from when altHold makes it one: a hold's from
// altHoldMin on, as before that it is a shortcut like any other key.
func (s *holdService) takeEscape(r *holdRun) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.tap != nil && !r.over.Load() && !r.menuOpen {
		r.escapeTaken = true
		r.tap.TakeEscape(r.escapeFrom)
	}
}

// escapeNow: run r is hands-free, which an Escape cancels at any time. Where the Escape is not
// taken yet (runHold has not looked where to go, or our menu has it), it will be from now on.
func (s *holdService) escapeNow(r *holdRun) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.escapeFrom == r.start {
		return
	}
	r.escapeFrom = r.start
	if r.escapeTaken {
		r.tap.TakeEscape(r.escapeFrom)
	}
}

// leaveEscape gives the Escape back to the app in front.
func (s *holdService) leaveEscape(r *holdRun) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.escapeTaken = false
	if r.tap != nil {
		r.tap.LeaveEscape()
	}
}

// runOver: a run finished by itself (it had nowhere to go, its session did not start or has
// ended), so the machine lets go of the keys.
func (s *holdService) runOver(r *holdRun) {
	if s.current == r {
		s.hold.letGo()
		s.finish(holdEnd{how: endGone})
	}
}

// watchWindow looks whether the window's hands-free session has ended by itself.
func (s *holdService) watchWindow(now time.Time) {
	r := s.current
	if r == nil || !r.handsFree || holdRoute(r.route.Load()) != routeComposer {
		return
	}
	if r.window.ended(now, s.snap) {
		s.log.Info("dictation: hands-free ended", "why", "the window's session is over")
		s.runOver(r)
	}
}

// runHold is one press: where it goes, the start tone, and the session.
func (s *holdService) runHold(r *holdRun) {
	defer func() {
		close(r.done)
		if !r.over.Load() {
			select {
			case s.overs <- r:
			case <-s.ctx.Done():
			}
		}
	}()
	// Only this goroutine reads prev; letting go of it keeps a chain of finished runs
	// from staying reachable through s.last.
	defer func() { r.prev = nil }()
	front := s.os.frontmost()
	pressed := front
	r.facts.OwnApp = pressed.PID == s.selfPID
	route := routeHold(r.facts)
	s.log.Info("dictation: hold", "route", route.String())
	if route == routeNowhere {
		return
	}
	if r.facts.Asked && r.facts.OwnApp && !r.facts.FieldTarget && !r.facts.ComposerTarget {
		pressed = frontApp{} // nothing here takes them
	}
	r.route.Store(int32(route))
	s.takeEscape(r)
	if route == routeSystem {
		r.secret = s.startedSecret(front)
	}
	if r.lower {
		// Only from here: a shortcut like Option+Left ends a hold sooner and must not dip it.
		s.os.lowerAudio(altHoldMin, r.decided)
	}
	if r.sounds > 0 {
		s.after(holdToneDelay, func() {
			if !r.over.Load() {
				s.os.playTone(toneStart, r.sounds)
			}
		})
	}
	if route == routeComposer {
		s.runComposer(r)
		return
	}
	s.runSystem(r, pressed)
}

// waitEnd is how the dictation ended; discarded too when the app is quitting. session closes
// when its session has ended (nil when only the keeper can tell). A hands-free one is then
// over; a hold still waits for its release, as a paste under a held key is no good.
func (s *holdService) waitEnd(r *holdRun, session <-chan struct{}) holdEnd {
	var gone <-chan struct{}
	locked := r.locked
	for {
		select {
		case end := <-r.end:
			return end
		case <-locked:
			locked, gone = nil, session
		case <-gone:
			return holdEnd{how: endGone}
		case <-s.ctx.Done():
			return holdEnd{how: endDiscarded}
		}
	}
}

// stopTone plays the stop tone, for a counted hold.
func (s *holdService) stopTone(r *holdRun) {
	if r.sounds > 0 {
		s.os.playTone(toneStop, r.sounds)
	}
}

// runComposer leaves the session to the window: it starts one on the press and ends it on
// the release, whatever phase its Start has reached. The window is not told of a lock: until
// the release, its session goes on.
func (s *holdService) runComposer(r *holdRun) {
	s.holdPhase(r, holdPhasePress)
	switch end := s.waitEnd(r, nil); end.how {
	case endDiscarded:
		if s.composers != nil && !end.missed {
			s.composers.drop(r.other)
		}
		s.holdPhase(r, holdPhaseDiscard)
		return
	case endCounted:
		s.holdPhase(r, holdPhaseRelease)
	case endGone:
	}
	s.stopTone(r)
}

func (s *holdService) holdPhase(r *holdRun, phase string) {
	if err := r.conn.Hold(s.ctx, phase); err != nil {
		s.log.Warn("dictation: hold", "phase", phase, "err", err)
	}
}

// runSystem opens the session, collects its phrases until the release, and queues the
// paste. The session may end by itself first (30 s of silence): what it heard still counts.
func (s *holdService) runSystem(r *holdRun, pressed frontApp) {
	if r.prev != nil {
		s.cutTail(r)
		select {
		case <-r.prev.done: // a flush still running would refuse this Start
		case <-s.ctx.Done():
			return
		}
	}
	id, err := s.startSession(r)
	if err != nil {
		s.log.Warn("dictation: start a system session", "err", err)
		return
	}
	began := time.Now()
	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	sess, err := followSession(ctx, r.conn, id)
	if err != nil {
		s.log.Warn("dictation: follow the session", "err", err)
		s.discardSession(r, id)
		return
	}
	end := s.waitEnd(r, sess.ended)
	if end.how == endDiscarded {
		if end.missed {
			s.keepMissed(r, id, sess, pressed, s.endedSecret(r, pressed), began)
			return
		}
		s.discardSession(r, id)
		return
	}
	// The microphone stays open for the tail, so the tone sounds into it: the engine knows
	// its length and takes nothing there for speech, and it does not end up as text.
	finished := make(chan struct{})
	if end.how == endCounted {
		r.released.Store(&id)
	}
	go func() {
		defer close(finished)
		if end.how == endGone {
			return
		}
		if err := r.conn.Release(s.ctx, id); err != nil {
			s.log.Warn("dictation: release the session", "err", err)
		}
	}()
	s.stopTone(r)
	secret := s.endedSecret(r, pressed)
	if end.here != nil {
		pressed = s.appHere(*end.here)
	}
	timeout := time.After(s.flushWait)
	for _, over := range []<-chan struct{}{sess.ended, finished} {
		select {
		case <-over:
		case <-timeout:
			s.log.Warn("dictation: no end after the flush; pasting what arrived")
		case <-s.ctx.Done():
			return
		}
	}
	phrases, last := sess.collected()
	job := pasteJob{text: joinPhrases(phrases), pressed: pressed, length: last.Sub(began)}
	select {
	case job.secret = <-secret:
	case <-s.ctx.Done():
		return
	}
	select {
	case s.pastes <- job:
	case <-s.ctx.Done():
	}
}

// startedSecret answers whether a password field has the keyboard in app front as a dictation
// starts. The words may land elsewhere, and are still that password. Off the run's goroutine:
// waiting on the app must not cost the first word.
func (s *holdService) startedSecret(front frontApp) <-chan bool {
	out := make(chan bool, 1)
	go func() { out <- s.os.passwordField(front.PID) }()
	return out
}

// endedSecret answers whether run r may have heard a password: a password field had the keyboard
// as it started, or has it as it ends, in the app it began in or the one in front now.
func (s *holdService) endedSecret(r *holdRun, pressed frontApp) <-chan bool {
	out := make(chan bool, 1)
	go func() {
		front := s.os.frontmost()
		out <- s.os.passwordField(front.PID) ||
			pressed.PID != 0 && pressed.PID != front.PID && s.os.passwordField(pressed.PID) ||
			<-r.secret
	}()
	return out
}

// keepMissed is a hold that ended because the keys could no longer be heard. Its words must not go
// into an app the user may have left, but they are not thrown away: what was said is written out
// and kept.
func (s *holdService) keepMissed(r *holdRun, id string, sess *holdSession, pressed frontApp, secret <-chan bool, began time.Time) {
	if err := r.conn.Finish(s.ctx, id); err != nil {
		s.log.Warn("dictation: finish the session", "err", err)
	}
	select {
	case <-sess.ended:
	case <-time.After(s.flushWait):
	case <-s.ctx.Done():
		return
	}
	select {
	case is := <-secret:
		if is {
			return
		}
	case <-s.ctx.Done():
		return
	}
	phrases, last := sess.collected()
	s.recent.add(recentDictation{Text: joinPhrases(phrases), At: time.Now(), Length: last.Sub(began), App: pressed.Name, Fate: fateLost})
}

// appHere is the app a tap that ends a hands-free dictation puts the text into: the user may
// have moved on since it began, and is where they want it. None (the text then waits on the
// clipboard) where a hold would not paste either: a terminal of ours, or another app with
// dictation.anywhere off.
func (s *holdService) appHere(f holdFacts) frontApp {
	front := s.os.frontmost()
	f.Usable, f.OwnApp = true, front.PID == s.selfPID
	if routeHold(f) != routeSystem {
		return frontApp{}
	}
	return front
}

// cutTail ends the last hold's tail now: a press means the next words are for this hold, and
// it should not wait out the last one's. What the tail heard so far still pastes.
func (s *holdService) cutTail(r *holdRun) {
	if id := r.prev.released.Load(); id != nil {
		if err := r.conn.Finish(s.ctx, *id); err != nil {
			s.log.Warn("dictation: cut the tail", "err", err)
		}
	}
}

// startSession opens the system session. Another client's session gives way, as it does to
// a composer: the speech it holds goes to its client first.
func (s *holdService) startSession(r *holdRun) (string, error) {
	id, err := r.conn.Start(s.ctx, overlayClientID)
	if connect.CodeOf(err) != connect.CodeAborted || r.other == "" {
		return id, err
	}
	if err := r.conn.Finish(s.ctx, r.other); err != nil {
		return "", err
	}
	return r.conn.Start(s.ctx, overlayClientID)
}

func (s *holdService) discardSession(r *holdRun, id string) {
	if err := r.conn.Stop(s.ctx, id); err != nil {
		s.log.Warn("dictation: discard the session", "err", err)
	}
}

// holdSession is a session's phrases as they arrive; ended closes with the stream.
type holdSession struct {
	mu      sync.Mutex
	phrases []string
	// last is when the last of them arrived.
	last  time.Time
	ended chan struct{}
}

// collected is the phrases so far, and when the last one arrived.
func (h *holdSession) collected() ([]string, time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.phrases, h.last
}

// followSession opens the Session stream and reads it until the session ends or ctx does.
// A dropped stream counts as the end: what arrived is all there will be.
func followSession(ctx context.Context, conn dictationConn, id string) (*holdSession, error) {
	stream, err := conn.Session(ctx, id)
	if err != nil {
		return nil, err
	}
	h := &holdSession{ended: make(chan struct{})}
	go func() {
		defer close(h.ended)
		defer func() { _ = stream.Close() }()
		for stream.Receive() {
			ev := stream.Msg()
			if p := ev.GetPhrase(); p != nil {
				h.mu.Lock()
				h.phrases, h.last = append(h.phrases, p.GetText()), time.Now()
				h.mu.Unlock()
			}
			if ev.GetEnded() != nil {
				return
			}
		}
	}()
	return h, nil
}

// pasteLoop lands texts one at a time, off the tap's thread and off the main thread:
// reading the pasteboard can wait on its owner, and a paste takes about 650 ms.
func (s *holdService) pasteLoop(ctx context.Context) {
	runtime.LockOSThread() // pasteHost's calls come from one thread
	for {
		select {
		case <-ctx.Done():
			return
		case job := <-s.pastes:
			s.land(job)
		}
	}
}

// land decides on the text now, not at the release: the flush took a moment, and the user
// may have moved on. Whatever goes wrong, the text ends up on the clipboard. Logs say what
// happened to it, never what it was.
func (s *holdService) land(job pasteJob) {
	front := s.os.frontmost()
	own := front.PID == s.selfPID
	facts := pasteFacts{
		Text: job.text, Pressed: job.pressed, Front: front,
		Password: s.os.passwordField(front.PID), Trusted: own || s.os.trusted(), Race: hasClipboardRace(front.Bundle),
	}
	action := decidePaste(facts)
	fate := fateCopied
	defer func() {
		// Not from or for a password field, though the clipboard has it.
		if job.again || job.secret || facts.Password {
			return
		}
		app := job.pressed.Name
		if app == "" {
			app = front.Name
		}
		s.recent.add(recentDictation{Text: job.text, At: time.Now(), Length: job.length, App: app, Fate: fate})
	}()
	s.log.Info("dictation: text", "action", action.String(), "runes", len([]rune(job.text)), "app", front.Name, "why", clipboardReason(facts))
	if action == pasteNothing {
		return
	}
	// The picker of recent dictations has the keyboard while it shows: the keys would go to it.
	s.beforePaste()
	var err error
	revision := s.inputs.Load()
	text := job.text
	previous := s.continued
	if job.again {
		previous = nil // it is the text as it was, not the next words of a sentence
	}
	s.continued = nil
	switch action {
	case pasteClipboard:
		if err := s.os.copyText(job.text); err != nil {
			s.log.Warn("dictation: copy the text", "err", err)
			fate = fateLost
		}
		return
	case pasteTyped:
		text = s.fitCaret(text, front.PID, revision, previous)
		err = s.os.typeText(text)
	case pasteKeys:
		text = s.fitCaret(text, front.PID, revision, previous)
		host := s.os.pasteboard()
		if own {
			host = s.os.pasteHere()
		}
		err = pasteText(host, text, s.pasteWait, func(line string) { s.log.Info("dictation: paste", "step", line) })
	}
	if err != nil {
		s.log.Warn("dictation: paste; leaving the text on the clipboard", "err", err)
		if err := s.os.copyText(job.text); err != nil {
			s.log.Warn("dictation: copy the text", "err", err)
			fate = fateLost
		}
		return
	}
	fate = fatePasted
	s.continued = &continuation{revision: revision, pid: front.PID, inserted: text}
}

// fitCaret is text as it should arrive at the caret: joined to the dictation before it if
// nothing has happened since, else spaced by what the app says is there.
func (s *holdService) fitCaret(text string, pid int, revision uint64, previous *continuation) string {
	if previous != nil && previous.revision == revision && previous.pid == pid {
		return joinContinuation(previous.inserted, text)
	}
	started := time.Now()
	before, known := s.os.charBeforeCaret(pid)
	s.log.Info("dictation: read the caret", "known", known, "ms", time.Since(started).Milliseconds())
	return smartSpaced(text, before, known)
}
