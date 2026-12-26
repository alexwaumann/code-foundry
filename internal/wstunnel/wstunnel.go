// Package wstunnel carries one server-streaming Connect call over one WebSocket, for the
// GUI: fetch streams count against WebKit's six connections per origin, and WebSockets do
// not.
//
// The wire, on a socket opened at Prefix + <procedure> (/stream/codefoundry.v1.EventService/Watch):
//
//	client: text    {"headers":{"Authorization":"Bearer ...","Content-Type":"application/connect+proto"}}
//	client: binary  the request body, as it would be POSTed
//	daemon: text    {"status":200,"headers":{...},"counts":true}
//	daemon: binary  one message per Flush of the handler: Connect's envelopes, unchanged
//	client: text    "1048576": the body bytes it has taken so far, sent as it goes
//	daemon: close   1000 once the handler has returned and no count is due, 1013 if a write failed first
//
// A socket opened at Prefix alone waits for its stream instead: the GUI opens a few ahead, so
// that a stream does not wait for a handshake. Its head names the procedure, with the same
// checks as a path ("procedure":"codefoundry.v1.EventService/Watch"), and may come up to
// Options.WaitingTimeout later; then everything is as above. One that leaves unused is not
// logged.
//
// Those counts are the flow control: a browser takes everything off the socket whether or not
// its page is running, so nothing else tells the daemon that a client has stopped reading. At
// most Options.Window bytes go uncounted. The head's "counts" is what lets a client send them: a
// daemon from before them, which an update leaves running, reads any text past the request as
// the client's close. The close frame waits for the last one: in WebKit a send that crosses it
// can fail the socket and lose what the page has not taken yet.
//
// The tunnel owns no RPC: it replays the call as a POST through Options.Next, so a new
// stream needs nothing here, and the bearer check, its scopes and Connect's framing and
// errors are the same as over HTTP.
package wstunnel

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"
)

// Prefix is the path the tunnel serves under.
const Prefix = "/stream/"

const (
	// readLimit caps each client message but the request's body.
	readLimit = 64 << 10
	// bodyLimit caps the body. Most requests that open a stream are small, but a trusted HTML
	// file's action is one of them and carries its text: a comment or a file.write has up to
	// 392 KiB of JSON (pageapi's ArgsLimit).
	bodyLimit = 512 << 10
	// bigBuffer is the most a response keeps between messages: a thread's snapshot can be
	// tens of megabytes, and the stream it opens may then stay idle for hours.
	bigBuffer = 1 << 20

	// defaultWindow is 0.1 s of a terminal at full speed, and about what a stopped page may
	// hold per stream. The client's step must stay smaller (ACK_BYTES in api/wsFetch.ts).
	defaultWindow = 8 << 20

	// countStep is how often the client counts, ACK_BYTES in api/wsFetch.ts: it sends one as soon
	// as this much has arrived since the last. Keep them equal. Smaller here, a close waits out
	// FinalTimeout for a count that is not coming; larger, a close can cross one.
	countStep = 2 << 20

	defaultFirstFrameTimeout = 5 * time.Second
	// defaultWaitingTimeout is how long a socket may wait for its stream. The GUI closes its
	// waiting ones before this, and takes none that has waited longer (WAITING_MS in
	// api/wsFetch.ts), so that a stream does not start on a socket closing under it.
	defaultWaitingTimeout = time.Minute
	// defaultMaxWaiting is far past the few the GUI keeps, and bounds what any page could make.
	defaultMaxWaiting   = 32
	defaultWriteTimeout = 30 * time.Second
	defaultFinalTimeout = time.Second
)

// forwarded are the head's headers a handler sees: Connect's, and the token. The rest are
// dropped, so a head cannot name a Host, an Origin, a forwarded address or a body length.
var forwarded = map[string]bool{
	"Authorization":            true,
	"Content-Type":             true,
	"Connect-Protocol-Version": true,
	"Connect-Timeout-Ms":       true,
	"Connect-Accept-Encoding":  true,
	"Connect-Content-Encoding": true,
}

// Options configures a Tunnel.
type Options struct {
	// AllowOrigin decides, before the upgrade, whether a page at origin may open a socket.
	AllowOrigin func(origin string) bool
	// Next runs the replayed call: the bearer check and the Connect handlers.
	Next http.Handler
	Log  *slog.Logger

	// FirstFrameTimeout bounds the wait for the head and the body. Zero: 5 s.
	FirstFrameTimeout time.Duration
	// WaitingTimeout bounds the wait for the head of a socket opened at Prefix alone. Zero: 1 min.
	WaitingTimeout time.Duration
	// MaxWaiting is how many sockets may wait for their head at once; past it one is refused
	// before the upgrade. Zero: 32.
	MaxWaiting int
	// WriteTimeout bounds each message, the wait for room in the window included, so a
	// client that stopped reading cannot pin a handler. Zero: 30 s.
	WriteTimeout time.Duration
	// FinalTimeout bounds the last flush, the wait for the client's last count, the close
	// handshake, and any write still blocked once the handler's context has ended. Zero: 1 s.
	FinalTimeout time.Duration
	// Window is how many body bytes may be out with no count from the client. A message
	// goes whole once there is room, so one may pass it. Zero: 8 MiB.
	Window int64
}

// Tunnel is the http.Handler behind Prefix.
type Tunnel struct {
	opts Options

	mu       sync.Mutex
	draining bool
	waiting  int // sockets opened at Prefix alone that have not named their stream
	open     sync.WaitGroup
}

// New returns a Tunnel.
func New(opts Options) *Tunnel {
	if opts.FirstFrameTimeout == 0 {
		opts.FirstFrameTimeout = defaultFirstFrameTimeout
	}
	if opts.WaitingTimeout == 0 {
		opts.WaitingTimeout = defaultWaitingTimeout
	}
	if opts.MaxWaiting == 0 {
		opts.MaxWaiting = defaultMaxWaiting
	}
	if opts.WriteTimeout == 0 {
		opts.WriteTimeout = defaultWriteTimeout
	}
	if opts.FinalTimeout == 0 {
		opts.FinalTimeout = defaultFinalTimeout
	}
	if opts.Window == 0 {
		opts.Window = defaultWindow
	}
	return &Tunnel{opts: opts}
}

// Drain refuses new tunnels and waits for open ones to finish, or for ctx. http.Server's
// Shutdown does not wait for hijacked connections, so this is what keeps a handler from
// outliving the stores behind it. It ends nothing itself: tunnels end when the requests'
// base context does.
func (t *Tunnel) Drain(ctx context.Context) error {
	t.mu.Lock()
	t.draining = true
	t.mu.Unlock()
	done := make(chan struct{})
	go func() {
		t.open.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("drain tunnels: %w", ctx.Err())
	}
}

// enter counts a tunnel in, and a waiting one among the waiting; false once draining, or with
// MaxWaiting waiting. Under the lock, so that no Add can race Drain's Wait.
func (t *Tunnel) enter(waiting bool) (bool, string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.draining {
		return false, "shutting down"
	}
	if waiting {
		if t.waiting >= t.opts.MaxWaiting {
			return false, "too many waiting sockets"
		}
		t.waiting++
	}
	t.open.Add(1)
	return true, ""
}

// named counts a waiting socket out of the waiting: it has named its stream, or gone.
func (t *Tunnel) named() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.waiting--
}

// ServeHTTP checks the upgrade and serves the tunnel. Origin comes first and needs no
// token: a WebSocket is exempt from CORS, so this is what keeps a page from the socket
// even holding a leaked token. The one Origin value checked here is the one handlers see;
// a second header is refused rather than picked from.
func (t *Tunnel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	origins := r.Header.Values("Origin")
	if len(origins) != 1 || !t.opts.AllowOrigin(origins[0]) {
		t.opts.Log.Info("tunnel refused", "origin", strings.Join(origins, ", "))
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}
	origin := origins[0]
	proc, ok := procedure(r.URL)
	waiting := !ok && r.URL.Path == Prefix && r.URL.RawPath == "" && r.URL.RawQuery == ""
	if !ok && !waiting {
		http.NotFound(w, r)
		return
	}
	if ok, why := t.enter(waiting); !ok {
		http.Error(w, why, http.StatusServiceUnavailable)
		return
	}
	defer t.open.Done()
	// A waiting socket leaves the waiting once it has named its stream, or however it ends: a
	// refused upgrade too, or MaxWaiting of those would stop every waiting socket for good.
	stillWaiting := waiting
	leave := func() {
		if stillWaiting {
			stillWaiting = false
			t.named()
		}
	}
	defer leave()
	// InsecureSkipVerify only because Origin has passed AllowOrigin above: the library's
	// own check passes an empty Origin and refuses wails://localhost, the production page.
	hj := &hijackCapture{ResponseWriter: w}
	c, err := websocket.Accept(hj, r, &websocket.AcceptOptions{InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return // Accept has answered.
	}
	defer func() { _ = c.CloseNow() }()
	c.SetReadLimit(readLimit)
	start := time.Now()
	var named *head
	if waiting {
		h, err := t.awaitStream(r, c, hj.conn)
		leave()
		if err != nil {
			// One that was never used says nothing: the GUI lets them go all day.
			if errors.Is(err, errBadRequest) {
				t.opts.Log.Info("tunnel closed", "origin", origin, "reason", "no request")
			}
			return
		}
		proc, named = h.stream, &h
	}
	log := t.opts.Log.With("procedure", proc, "origin", origin)
	log.Info("tunnel open")
	reason, cause := t.serve(r, c, hj.conn, proc, origin, named)
	attrs := []any{"reason", reason, "dur", time.Since(start).Round(time.Millisecond).String()}
	if cause != nil {
		attrs = append(attrs, "err", cause.Error())
	}
	log.Info("tunnel closed", attrs...)
}

// hijackCapture keeps the connection Accept hijacks, the one thing hangUp can always close: the
// library's Close can sit in a read with no deadline.
type hijackCapture struct {
	http.ResponseWriter
	conn net.Conn
}

// Hijack hijacks through any wrapper of the writer (the daemon's statusRecorder).
func (h *hijackCapture) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	c, rw, err := http.NewResponseController(h.ResponseWriter).Hijack()
	h.conn = c
	return c, rw, err
}

// procedure is the server-streaming procedure u names (serverStream), or false. Anything
// percent-encoded is refused rather than decoded into a name.
func procedure(u *url.URL) (string, bool) {
	name, ok := strings.CutPrefix(u.Path, Prefix)
	if !ok || u.RawPath != "" || u.RawQuery != "" {
		return "", false
	}
	return serverStream(name)
}

// serverStream is the one value everything downstream uses: the path of the server-streaming
// procedure name names, from a socket's path or a waiting one's head, or false. Only a name the
// generated code registered passes, so no path reaches another route, and a unary or
// client-streaming procedure stops here: unary calls stay on HTTP, and a client stream's later
// messages would never be read.
func serverStream(name string) (string, bool) {
	service, method, ok := strings.Cut(name, "/")
	if !ok {
		return "", false
	}
	d, err := protoregistry.GlobalFiles.FindDescriptorByName(protoreflect.FullName(service))
	if err != nil {
		return "", false
	}
	sd, ok := d.(protoreflect.ServiceDescriptor)
	if !ok {
		return "", false
	}
	md := sd.Methods().ByName(protoreflect.Name(method))
	if md == nil || !md.IsStreamingServer() || md.IsStreamingClient() {
		return "", false
	}
	return "/" + name, true
}

// awaitStream reads a waiting socket's head, up to WaitingTimeout: errBadRequest for a bad one,
// any other error for one that never came, and either way the socket is closed.
func (t *Tunnel) awaitStream(r *http.Request, c *websocket.Conn, conn net.Conn) (head, error) {
	ctx, cancel := context.WithTimeout(r.Context(), t.opts.WaitingTimeout)
	defer cancel()
	h, err := readHead(ctx, c, true)
	if err != nil {
		read, stopRead := context.WithCancel(context.Background())
		defer stopRead()
		go readUntilGone(read, c, func([]byte) bool { return false }, func(error) {})
		t.hangUp(c, conn, websocket.StatusPolicyViolation, "bad request", stopRead)
	}
	return h, err
}

// serve runs one accepted tunnel and says how it ended, and for "client gone" what failed.
//
// The socket must outlive the handler's context, or the end of the stream is lost at
// shutdown: the daemon cancels requests first. So the context readUntilGone reads under,
// which closes the socket when it ends, is detached from r's, and so are writes
// (response.send). The client going cancels the handler; the handler's context ending does
// not touch the socket.
func (t *Tunnel) serve(r *http.Request, c *websocket.Conn, conn net.Conn, proc, origin string, named *head) (string, error) {
	read, stopRead := context.WithCancel(context.Background())
	defer stopRead()

	first, cancelFirst := context.WithTimeout(r.Context(), t.opts.FirstFrameTimeout)
	defer cancelFirst()
	var err error
	if named == nil {
		var h head
		h, err = readHead(first, c, false)
		named = &h
	}
	var body []byte
	if err == nil {
		body, err = readBody(first, c)
	}
	header := named.header
	if err != nil {
		// A deadline or an oversized message has only sent the close frame: the socket is
		// still open, and hangUp ends it.
		go readUntilGone(read, c, func([]byte) bool { return false }, func(error) {})
		t.hangUp(c, conn, websocket.StatusPolicyViolation, "bad request", stopRead)
		return "no request", nil
	}

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	end := newClientEnd()
	room := newWindow(t.opts.Window)
	go readUntilGone(read, c, room.ack, func(err error) {
		end.note(err)
		cancel()
	})

	header.Set("Origin", origin)
	req := (&http.Request{
		Method: http.MethodPost,
		// Built, not parsed: proc is what was validated, and nothing can re-read it as a
		// query or another path. Host and RemoteAddr are the upgrade's, already checked.
		URL:           &url.URL{Path: proc},
		RequestURI:    proc,
		Proto:         "HTTP/1.1",
		ProtoMajor:    1,
		ProtoMinor:    1,
		Header:        header,
		Body:          io.NopCloser(bytes.NewReader(body)),
		ContentLength: int64(len(body)),
		Host:          r.Host,
		RemoteAddr:    r.RemoteAddr,
	}).WithContext(ctx)
	w := &response{conn: c, header: http.Header{}, end: end, ctx: ctx, abort: cancel, room: room, writeTimeout: t.opts.WriteTimeout, finalTimeout: t.opts.FinalTimeout}
	t.opts.Next.ServeHTTP(w, req)
	cancel()
	w.Flush()
	// A write that failed on its own may only be the news arriving early: the read that finds a
	// client's close frame shuts the socket before it returns, so the next write fails first.
	// That read is about to report, and what it saw decides. A timeout says nothing about it.
	if w.err != nil && !errors.Is(w.err, context.DeadlineExceeded) && !errors.Is(w.err, context.Canceled) {
		end.settle(t.opts.FinalTimeout)
	}
	// Before hangUp: the answer to the daemon's own close frame is a close frame too. A stream
	// that went out whole is judged by the client as it was when its end was sent: the client can
	// have taken the end and gone before this line runs, and that is not its leaving early.
	left := w.left
	if w.err != nil {
		left = end.Load()
	}
	reason := closeReason(left, w.err)
	// A 1000 says the end of stream is in the body, and after a failed write it is not.
	code := websocket.StatusNormalClosure
	if w.err != nil {
		code = websocket.StatusTryAgainLater
	} else {
		room.awaitCounts(end.told, t.opts.FinalTimeout)
	}
	t.hangUp(c, conn, code, "", stopRead)
	if reason != "client gone" {
		return reason, nil
	}
	return reason, cmp.Or(end.cause(), w.err)
}

// clientEnd is what the read side saw of the client while the handler ran. The first
// sighting stands: the read that fails after a write has closed the socket says nothing.
type clientEnd struct {
	atomic.Int32
	once sync.Once
	told chan struct{} // closed at the first sighting
	why  error         // the read's error; set before the state, so a Load that sees it may read this
}

func newClientEnd() *clientEnd { return &clientEnd{told: make(chan struct{})} }

const (
	clientThere   = iota
	clientClosed  // it sent a close frame, or data, which counts as one
	clientDropped // the connection died with no close frame
)

// note records how a read ended; nil is data past the request.
func (e *clientEnd) note(err error) {
	end := int32(clientClosed)
	if err != nil && websocket.CloseStatus(err) == -1 {
		end = clientDropped
	}
	e.once.Do(func() {
		e.why = err
		e.Store(end)
		close(e.told)
	})
}

// settle waits up to d for the first sighting.
func (e *clientEnd) settle(d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-e.told:
	case <-t.C:
	}
}

// cause is the read's error, once there has been a sighting.
func (e *clientEnd) cause() error {
	if e.Load() == clientThere {
		return nil
	}
	return e.why
}

// closeReason says how a tunnel ended, for the log. A client's close comes first: the
// handler's end of stream is then written to a closed socket, and that failed write is not
// news. Past that a write that ran out of time is a stuck client, and any other failed write,
// or a read that died, is a client that left with no close.
//
// A write's deadline is a timeout even with a dead read, since it closes the socket and so ends
// the read too. A cancelled one depends on why: the read dying cancels the handler and so ends
// the wait, which is the client going, and with the read alive it is a shutdown cutting off a
// client that was not taking anything.
func closeReason(end int32, writeErr error) string {
	switch {
	case end == clientClosed:
		return "client closed"
	case errors.Is(writeErr, context.DeadlineExceeded):
		return "write timeout"
	case errors.Is(writeErr, context.Canceled) && end != clientDropped:
		return "write timeout"
	case writeErr != nil, end == clientDropped:
		return "client gone"
	}
	return "served"
}

// readUntilGone reads the socket until it is closed, giving text messages to ack and calling
// gone, with the read's error, on anything else: past the head and the body, any data that is
// not a count counts as the client's close. This is CloseRead without its data path, which
// waits on itself before it cancels. A reader must run for ping, pong and close frames to be
// seen at all.
func readUntilGone(ctx context.Context, c *websocket.Conn, ack func([]byte) bool, gone func(error)) {
	for {
		typ, b, err := c.Read(ctx)
		if err == nil && typ == websocket.MessageText && ack(b) {
			continue
		}
		gone(err)
		if err != nil {
			return
		}
	}
}

// window is the flow control: the body bytes sent, those the client has counted, and what
// wakes a sender waiting for room.
type window struct {
	size int64

	mu    sync.Mutex
	sent  int64
	acked int64
	moved chan struct{} // closed and replaced by each count
}

func newWindow(size int64) *window { return &window{size: size, moved: make(chan struct{})} }

// ack takes a client's count; false for anything that is not one: not a number, or a number
// that goes backwards or past what was sent.
func (w *window) ack(b []byte) bool {
	n, err := strconv.ParseInt(string(b), 10, 64)
	if err != nil {
		return false
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if n < w.acked || n > w.sent {
		return false
	}
	w.acked = n
	close(w.moved)
	w.moved = make(chan struct{})
	return true
}

// reserve waits until n more bytes may go, or for ctx, and counts them as sent.
func (w *window) reserve(ctx context.Context, n int) error {
	for {
		w.mu.Lock()
		if w.sent-w.acked < w.size {
			w.sent += int64(n)
			w.mu.Unlock()
			return nil
		}
		moved := w.moved
		w.mu.Unlock()
		select {
		case <-moved:
		case <-ctx.Done():
			return fmt.Errorf("wait for the client's count: %w", ctx.Err())
		}
	}
}

// awaitCounts waits until the client has no count left to send, for up to d or until it has gone.
// Less than countStep uncounted means none is due: the client counts on passing a step past its
// last count, and that is all a close frame may not cross. A client that has stopped, or never
// counts, costs d.
func (w *window) awaitCounts(gone <-chan struct{}, d time.Duration) {
	limit := time.NewTimer(d)
	defer limit.Stop()
	for {
		w.mu.Lock()
		due := w.sent-w.acked >= countStep
		moved := w.moved
		w.mu.Unlock()
		if !due {
			return
		}
		select {
		case <-moved:
		case <-gone:
			return
		case <-limit.C:
			return
		}
	}
}

// hangUp closes the socket with code. Close waits for a client's answer, 5 s at best and with
// no deadline at all while it skips the rest of a frame a client never finishes, and CloseNow
// cannot cut that short. Closing the connection under it can, so FinalTimeout bounds any
// client that does not answer.
func (t *Tunnel) hangUp(c *websocket.Conn, conn net.Conn, code websocket.StatusCode, reason string, stopRead context.CancelFunc) {
	timer := time.AfterFunc(t.opts.FinalTimeout, func() {
		stopRead()
		_ = conn.Close()
	})
	defer timer.Stop()
	_ = c.Close(code, reason)
}

// errBadRequest is a head or body that is not what the wire asks for. Never wraps what the
// client sent: the head holds the token.
var errBadRequest = errors.New("malformed tunnel request")

// head is a request's first message: its forwarded headers, and for a waiting socket the
// stream it names.
type head struct {
	header http.Header
	stream string
}

// readHead reads the head. A waiting socket's names its stream, and any other's may not, so
// that no head can say something else than its path.
func readHead(ctx context.Context, c *websocket.Conn, waiting bool) (head, error) {
	typ, raw, err := c.Read(ctx)
	if err != nil {
		return head{}, err
	}
	if typ != websocket.MessageText {
		return head{}, errBadRequest
	}
	var h struct {
		Headers   map[string]string `json:"headers"`
		Procedure *string           `json:"procedure"`
	}
	if json.Unmarshal(raw, &h) != nil || (h.Procedure != nil) != waiting {
		return head{}, errBadRequest
	}
	var stream string
	if waiting {
		var ok bool
		if stream, ok = serverStream(*h.Procedure); !ok {
			return head{}, errBadRequest
		}
	}
	header, err := allowedHeaders(h.Headers)
	if err != nil {
		return head{}, err
	}
	return head{header, stream}, nil
}

// readBody reads the body.
func readBody(ctx context.Context, c *websocket.Conn) ([]byte, error) {
	c.SetReadLimit(bodyLimit)
	typ, body, err := c.Read(ctx)
	if err != nil {
		return nil, err
	}
	c.SetReadLimit(readLimit)
	if typ != websocket.MessageBinary {
		return nil, errBadRequest
	}
	return body, nil
}

// allowedHeaders keeps the head's forwarded headers. Two spellings of one name are refused:
// map order would otherwise choose which Authorization the bearer check reads.
func allowedHeaders(in map[string]string) (http.Header, error) {
	out := make(http.Header, len(forwarded)+1)
	for k, v := range in {
		name := http.CanonicalHeaderKey(k)
		if !forwarded[name] {
			continue
		}
		if _, dup := out[name]; dup {
			return nil, errBadRequest
		}
		out[name] = []string{v}
	}
	return out, nil
}

// response is the http.ResponseWriter the replayed call writes to: the head goes out as one
// text message at the first Flush, and each Flush's bytes as one binary message.
type response struct {
	conn   *websocket.Conn
	header http.Header
	status int
	sent   bool
	buf    bytes.Buffer
	err    error

	end  *clientEnd
	left int32 // end as the last message was sent

	ctx          context.Context // the handler's
	abort        context.CancelFunc
	room         *window
	writeTimeout time.Duration
	finalTimeout time.Duration
}

// Header implements http.ResponseWriter.
func (w *response) Header() http.Header { return w.header }

// WriteHeader implements http.ResponseWriter.
func (w *response) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
}

// Write implements http.ResponseWriter. Bytes wait for Flush, as they would in a buffer.
func (w *response) Write(b []byte) (int, error) {
	if w.err != nil {
		return 0, w.err
	}
	w.WriteHeader(http.StatusOK)
	return w.buf.Write(b)
}

// Flush implements http.Flusher. A failure surfaces on the next Write.
func (w *response) Flush() {
	w.WriteHeader(http.StatusOK)
	if !w.sent {
		w.sent = true
		headers := make(map[string]string, len(w.header))
		for k, v := range w.header {
			headers[k] = strings.Join(v, ", ")
		}
		head, err := json.Marshal(struct {
			Status  int               `json:"status"`
			Headers map[string]string `json:"headers"`
			Counts  bool              `json:"counts"`
		}{w.status, headers, true})
		if err != nil {
			w.fail(err)
			return
		}
		w.send(websocket.MessageText, head)
	}
	if w.buf.Len() > 0 {
		w.send(websocket.MessageBinary, w.buf.Bytes())
	}
	if w.buf.Cap() > bigBuffer {
		w.buf = bytes.Buffer{}
	}
	w.buf.Reset()
}

// send writes one message, on a context of its own: Write closes the socket when its
// context ends, and the end of the stream is written after the handler's has. A write gets
// writeTimeout, or finalTimeout from the moment the handler's context is done, so a stuck
// client cannot hold shutdown for the rest of the deadline. A body message waits for room in
// the window on the same clock, which is what a page that stopped reading runs into: its
// browser keeps the socket empty, so the write itself would never block.
func (w *response) send(typ websocket.MessageType, b []byte) {
	if w.err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), w.writeTimeout)
	defer cancel()
	stop := context.AfterFunc(w.ctx, func() { time.AfterFunc(w.finalTimeout, cancel) })
	defer stop()
	if typ == websocket.MessageBinary {
		if err := w.room.reserve(ctx, len(b)); err != nil {
			w.fail(err)
			return
		}
	}
	w.left = w.end.Load()
	if err := w.conn.Write(ctx, typ, b); err != nil {
		w.fail(err)
	}
}

// fail keeps err for the next Write and ends the handler, which may be waiting on no write.
func (w *response) fail(err error) {
	w.err = err
	w.abort()
}
