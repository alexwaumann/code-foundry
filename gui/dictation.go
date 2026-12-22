package main

import (
	"context"
	"log/slog"
	"sync/atomic"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/dictate"
)

const (
	// dictationRetry is how long the watcher waits before reconnecting to the daemon.
	dictationRetry = 2 * time.Second
	// micReopenTries and micReopenWait: after the audio hardware changed, opening the
	// microphone again is tried this many times this far apart (a headset's input may
	// not be ready the moment it connects).
	micReopenTries = 3
	micReopenWait  = 300 * time.Millisecond
	// micSettle is how quiet the hardware must go before the microphone is touched after a
	// change, and micSettleMost the longest that wait lasts. A headset changing mode sends
	// several, and tearing an engine down in the middle of one crashed the app.
	micSettle     = 500 * time.Millisecond
	micSettleMost = 2 * time.Second
	// micMostReopens is how many changes one session rides out. Opening a microphone can
	// itself change the hardware, so without a limit a session could flap until it ended.
	micMostReopens = 3
)

// dictationStream is the client side of DictationService.Watch.
type dictationStream interface {
	Receive() bool
	Msg() *v1.DictationSnapshot
	Err() error
	Close() error
}

// audioSink is an open DictationService.Audio client stream.
type audioSink interface {
	Send(*v1.DictationAudioFrame) error
	// Close ends the stream and waits for the daemon's reply.
	Close() error
}

// dictationConn is DictationService as the watcher uses it (daemonDictation; a fake in
// tests).
type dictationConn interface {
	Watch(ctx context.Context) (dictationStream, error)
	Audio(ctx context.Context) audioSink
	MicDenied(ctx context.Context, denied bool) error
	// Stop ends a session and drops what it holds; Finish transcribes that first.
	Stop(ctx context.Context, sessionID string) error
	Finish(ctx context.Context, sessionID string) error
	// Release is Finish for the hold key's release: frames keep counting for the tail.
	Release(ctx context.Context, sessionID string) error
	Start(ctx context.Context, clientID string) (string, error)
	Session(ctx context.Context, sessionID string) (sessionStream, error)
	// Hold runs dictation.hold: the hold key, for the window's composer.
	Hold(ctx context.Context, phase string) error
	Accessibility(ctx context.Context, a *v1.DictationAccessibility) error
	Inputs(ctx context.Context, in *v1.DictationInputs) error
}

// sessionStream is the client side of DictationService.Session.
type sessionStream interface {
	Receive() bool
	Msg() *v1.DictationSessionEvent
	Err() error
	Close() error
}

// overlayObserver hears what Watch says, for the dictation overlay (OverlayService).
type overlayObserver interface {
	observe(*v1.DictationSnapshot)
	lost()
}

// holdObserver hears what Watch says, for the hold key (holdService). A snapshot comes with
// the connection it arrived on, for the hold's own calls.
type holdObserver interface {
	observe(dictationConn, *v1.DictationSnapshot)
	lost()
}

// dictationWatcher makes the host the daemon's microphone (docs/notes/dictation-3-host.md):
// it follows DictationService.Watch and, while the snapshot is LISTENING, captures the
// microphone and streams it to the session with DictationService.Audio. It asks for the
// microphone permission on the first session, never before, and touches nothing while
// dictation is off. Fields are injectable for tests; watchDictation fills them.
type dictationWatcher struct {
	// dial connects to the daemon; ending ctx must end what it opened.
	dial  func(ctx context.Context) (dictationConn, error)
	mic   microphone
	log   *slog.Logger
	retry time.Duration
	// reopenWait is the pause between tries to reopen the microphone after a change.
	reopenWait time.Duration
	// settle and settleMost are micSettle and micSettleMost; 0 in tests.
	settle, settleMost time.Duration
	// anywhere gets dictation.enabled && dictation.anywhere from every snapshot (a heartbeat
	// carries none, and a lost stream says nothing, so neither calls it). Nil in tests that
	// do not care.
	anywhere func(on bool)
	// overlay, hold and inputs, when set, are told of every snapshot.
	overlay overlayObserver
	hold    holdObserver
	inputs  holdObserver
	// micChoice is the last snapshot's settings for choosing an input.
	micChoice atomic.Pointer[micChoice]
}

// micChoice is dictation.microphone and dictation.avoid_bluetooth.
type micChoice struct {
	microphone string
	avoid      bool
}

// watchDictation runs the dictation watcher over the host's daemon client until ctx
// ends, reconnecting when the daemon restarts (connectDaemon may start it). window is the
// daemon's endpoint with the window's token, for the one command the host runs itself.
func watchDictation(ctx context.Context, connectDaemon func(context.Context) (*client.Client, error), window func() (client.Endpoint, error), mic microphone, anywhere func(on bool), overlay overlayObserver, hold, inputs holdObserver, log *slog.Logger) {
	w := dictationWatcher{
		dial: func(ctx context.Context) (dictationConn, error) {
			c, err := connectDaemon(ctx)
			if err != nil {
				return nil, err
			}
			ep, err := window()
			if err != nil {
				return nil, err
			}
			return daemonDictation{c: c.Dictation, commands: client.NewLoopback(ep.BaseURL, ep.Token).Command}, nil
		},
		mic:        mic,
		log:        log,
		retry:      dictationRetry,
		reopenWait: micReopenWait,
		settle:     micSettle,
		settleMost: micSettleMost,
		anywhere:   anywhere,
		overlay:    overlay,
		hold:       hold,
		inputs:     inputs,
	}
	w.run(ctx)
}

// run watches until ctx ends.
func (w *dictationWatcher) run(ctx context.Context) {
	for ctx.Err() == nil {
		err := w.once(ctx)
		if ctx.Err() != nil {
			return
		}
		w.log.Debug("dictation watch ended; reconnecting", "err", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(w.retry):
		}
	}
}

// micSession is the capture for one listening session.
type micSession struct {
	id     string
	cancel context.CancelFunc
	done   chan struct{}
}

// stop ends the session's capture and waits for it.
func (s *micSession) stop() {
	s.cancel()
	<-s.done
}

// once follows one Watch stream until it ends. Ending it stops any capture.
func (w *dictationWatcher) once(parent context.Context) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	conn, err := w.dial(ctx)
	if err != nil {
		return err
	}
	stream, err := conn.Watch(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = stream.Close() }()
	if w.overlay != nil {
		defer w.overlay.lost()
	}
	if w.hold != nil {
		defer w.hold.lost()
	}
	if w.inputs != nil {
		defer w.inputs.lost()
	}

	var sess *micSession
	defer func() {
		if sess != nil {
			sess.stop()
		}
	}()
	// The daemon's view, from the last snapshot (a heartbeat carries none).
	var enabled, denied bool
	first := true
	for stream.Receive() {
		snap := stream.Msg()
		if snap.GetHeartbeat() == nil {
			enabled, denied = snap.GetEnabled(), snap.GetMicDenied()
			w.micChoice.Store(&micChoice{microphone: snap.GetMicrophone(), avoid: snap.GetAvoidBluetooth()})
			if w.anywhere != nil {
				w.anywhere(snap.GetEnabled() && snap.GetAnywhere())
			}
			id := ""
			if snap.GetState() == v1.DictationState_DICTATION_STATE_LISTENING {
				id = snap.GetSession().GetId()
			}
			// A hold starts its session on a connection that has seen a snapshot, so one
			// already open here is a hold this host has lost. Opening the microphone for
			// it would listen with no key held, and a crash in the microphone would come
			// back at every launch until the daemon restarted.
			stale := first && id != "" && snap.GetSession().GetClientId() == overlayClientID
			first = false
			if stale {
				w.log.Warn("dictation: ending a hold left open", "session", id)
				w.stopSession(ctx, conn, id)
				id = ""
			}
			if sess != nil && sess.id != id {
				sess.stop()
				sess = nil
			}
			if sess == nil && id != "" {
				sess = w.startSession(ctx, conn, id, denied)
			}
			// After the capture started: the first show creates the window.
			if w.overlay != nil && !stale {
				w.overlay.observe(snap)
			}
			if w.hold != nil {
				w.hold.observe(conn, snap)
			}
			if w.inputs != nil {
				w.inputs.observe(conn, snap)
			}
		}
		// The user may have allowed the microphone in System Settings since it was
		// denied: tell the daemon (checked on every snapshot and heartbeat, so within
		// seconds). A session checks for itself.
		if enabled && denied && sess == nil && w.mic.Permission() == micGranted {
			w.reportDenied(ctx, conn, false)
			denied = false
		}
	}
	return stream.Err()
}

// startSession runs the capture for session id until stop. daemonDenied is what the
// daemon last said about the permission.
func (w *dictationWatcher) startSession(connCtx context.Context, conn dictationConn, id string, daemonDenied bool) *micSession {
	ctx, cancel := context.WithCancel(connCtx)
	s := &micSession{id: id, cancel: cancel, done: make(chan struct{})}
	go func() {
		defer close(s.done)
		w.capture(ctx, connCtx, conn, id, daemonDenied)
	}()
	return s
}

// capture asks for the microphone if needed, then streams it to session id until ctx
// ends. Without the microphone it reports the denial and stops the session, so the
// composer returns to idle and shows why. The audio stream lives on connCtx so it is
// closed cleanly, not cancelled, when the session ends.
func (w *dictationWatcher) capture(ctx, connCtx context.Context, conn dictationConn, id string, daemonDenied bool) {
	perm := w.mic.Permission()
	if perm == micUndetermined {
		w.log.Info("dictation: asking for the microphone")
		granted, err := w.mic.RequestAccess(ctx)
		switch {
		case ctx.Err() != nil:
			return
		case err != nil:
			w.log.Warn("dictation: microphone permission", "err", err)
		}
		perm = micDenied
		if granted {
			perm = micGranted
		}
	}
	if perm != micGranted {
		w.log.Info("dictation: microphone denied; stopping the session", "session", id)
		if !daemonDenied {
			w.reportDenied(ctx, conn, true)
		}
		w.stopSession(ctx, conn, id)
		return
	}
	if daemonDenied {
		w.reportDenied(ctx, conn, false)
	}
	opened := time.Now()
	mic, err := w.openMic()
	if err != nil {
		w.log.Warn("dictation: cannot open the microphone; stopping the session", "session", id, "err", err)
		w.stopSession(ctx, conn, id)
		return
	}
	w.log.Info("dictation: microphone open", "session", id, "open_ms", time.Since(opened).Milliseconds())
	sink := conn.Audio(connCtx)
	defer func() {
		mic.Stop()
		if err := sink.Close(); err != nil && connCtx.Err() == nil {
			w.log.Debug("dictation: audio stream", "err", err)
		}
		w.log.Info("dictation: microphone closed", "session", id)
	}()
	reopens := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-mic.Changed():
			// AirPods connecting, say: the old capture is stale. Open the new input and keep
			// streaming to the same session, or end it so the mic returns to idle now.
			if reopens++; reopens > micMostReopens {
				w.log.Warn("dictation: the audio hardware keeps changing; stopping the session", "session", id)
				w.stopSession(ctx, conn, id)
				return
			}
			w.log.Info("dictation: the audio hardware changed; reopening the microphone", "session", id)
			if !w.settleHardware(ctx, mic) {
				return
			}
			mic.Stop()
			next, err := w.reopen(ctx)
			if err != nil {
				if ctx.Err() == nil {
					w.log.Warn("dictation: cannot reopen the microphone; stopping the session", "session", id, "err", err)
					w.stopSession(ctx, conn, id)
				}
				return
			}
			mic = next
		case f, ok := <-mic.Frames():
			if !ok {
				if ctx.Err() == nil {
					w.log.Warn("dictation: the microphone stopped; stopping the session", "session", id)
					w.stopSession(ctx, conn, id)
				}
				return
			}
			if err := sink.Send(&v1.DictationAudioFrame{SessionId: id, Pcm: f.pcm, Rms: f.rms}); err != nil {
				w.log.Debug("dictation: audio stream", "err", err)
				return
			}
		}
	}
}

// settleHardware waits for the audio hardware to stop changing, false if ctx ends first.
func (w *dictationWatcher) settleHardware(ctx context.Context, mic micCapture) bool {
	quiet := time.NewTimer(w.settle)
	defer quiet.Stop()
	most := time.NewTimer(w.settleMost)
	defer most.Stop()
	for {
		select {
		case <-ctx.Done():
			return false
		case <-mic.Changed():
			quiet.Reset(w.settle)
		case <-quiet.C:
			return true
		case <-most.C:
			return true
		}
	}
}

// reopen opens the microphone again after a hardware change, micReopenTries times
// reopenWait apart.
func (w *dictationWatcher) reopen(ctx context.Context) (micCapture, error) {
	var err error
	for try := range micReopenTries {
		if try > 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(w.reopenWait):
			}
		}
		var mic micCapture
		if mic, err = w.openMic(); err == nil {
			return mic, nil
		}
	}
	return nil, err
}

// openMic opens the input the settings choose among what is connected now, so a microphone
// that has come back is picked up here. An input that will not open gives way to the system
// default: a session on the wrong microphone beats none.
func (w *dictationWatcher) openMic() (micCapture, error) {
	var choice micChoice
	if c := w.micChoice.Load(); c != nil {
		choice = *c
	}
	list := w.mic.Inputs()
	pick := dictate.PickMicrophone(dictate.InputFacts{
		Inputs: list.Devices, Default: list.Default, LidClosed: list.LidClosed,
		Microphone: choice.microphone, AvoidBluetooth: choice.avoid,
	})
	mic, err := w.mic.Start(pick.UID)
	if err != nil && pick.UID != "" {
		w.log.Warn("dictation: cannot open the chosen input; using the system default", "state", string(pick.State), "err", err)
		return w.mic.Start("")
	}
	return mic, err
}

func (w *dictationWatcher) reportDenied(ctx context.Context, conn dictationConn, denied bool) {
	if err := conn.MicDenied(ctx, denied); err != nil {
		w.log.Warn("dictation: report microphone permission", "denied", denied, "err", err)
	}
}

func (w *dictationWatcher) stopSession(ctx context.Context, conn dictationConn, id string) {
	if err := conn.Stop(ctx, id); err != nil {
		w.log.Warn("dictation: stop session", "session", id, "err", err)
	}
}

// daemonDictation is dictationConn over the daemon's DictationService client.
type daemonDictation struct {
	c        codefoundryv1connect.DictationServiceClient
	commands codefoundryv1connect.CommandServiceClient
}

func (d daemonDictation) Watch(ctx context.Context) (dictationStream, error) {
	return d.c.Watch(ctx, connect.NewRequest(&v1.WatchDictationRequest{}))
}

func (d daemonDictation) Audio(ctx context.Context) audioSink {
	return audioStream{d.c.Audio(ctx)}
}

func (d daemonDictation) MicDenied(ctx context.Context, denied bool) error {
	_, err := d.c.MicDenied(ctx, connect.NewRequest(&v1.DictationMicDeniedRequest{Denied: denied}))
	return err
}

func (d daemonDictation) Stop(ctx context.Context, sessionID string) error {
	_, err := d.c.Stop(ctx, connect.NewRequest(&v1.StopDictationRequest{SessionId: sessionID}))
	return err
}

func (d daemonDictation) Finish(ctx context.Context, sessionID string) error {
	_, err := d.c.Stop(ctx, connect.NewRequest(&v1.StopDictationRequest{SessionId: sessionID, Flush: true}))
	return err
}

func (d daemonDictation) Release(ctx context.Context, sessionID string) error {
	_, err := d.c.Stop(ctx, connect.NewRequest(&v1.StopDictationRequest{SessionId: sessionID, Flush: true, Tail: true}))
	return err
}

func (d daemonDictation) Start(ctx context.Context, clientID string) (string, error) {
	res, err := d.c.Start(ctx, connect.NewRequest(&v1.StartDictationRequest{ClientId: clientID}))
	if err != nil {
		return "", err
	}
	return res.Msg.GetSessionId(), nil
}

func (d daemonDictation) Session(ctx context.Context, sessionID string) (sessionStream, error) {
	return d.c.Session(ctx, connect.NewRequest(&v1.DictationSessionRequest{SessionId: sessionID}))
}

func (d daemonDictation) Hold(ctx context.Context, phase string) error {
	_, err := d.commands.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{
		Name: "dictation.hold",
		Args: map[string]string{"phase": phase},
		// The app's own key: a call that names no view is an unnamed caller's. The daemon
		// runs this one only for the window's token (docs/notes/internal-commands.md).
		Context: &v1.UiContext{ActiveView: "dictation"},
	}))
	return err
}

func (d daemonDictation) Inputs(ctx context.Context, in *v1.DictationInputs) error {
	_, err := d.c.Inputs(ctx, connect.NewRequest(&v1.DictationInputsRequest{Inputs: in}))
	return err
}

func (d daemonDictation) Accessibility(ctx context.Context, a *v1.DictationAccessibility) error {
	_, err := d.c.Accessibility(ctx, connect.NewRequest(&v1.DictationAccessibilityRequest{Accessibility: a}))
	return err
}

type audioStream struct {
	s *connect.ClientStreamForClient[v1.DictationAudioFrame, v1.DictationAudioResponse]
}

func (a audioStream) Send(f *v1.DictationAudioFrame) error { return a.s.Send(f) }

func (a audioStream) Close() error {
	_, err := a.s.CloseAndReceive()
	return err
}
