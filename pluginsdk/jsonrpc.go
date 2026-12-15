package pluginsdk

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"runtime/debug"
	"strconv"
	"sync"
	"sync/atomic"
)

// JSON-RPC error codes: the standard ones, then the protocol's own.
const (
	CodeParseError     = -32700
	CodeInvalidRequest = -32600
	// CodeMethodNotFound is also the answer to a method this host or plugin does not
	// support (yet).
	CodeMethodNotFound = -32601
	CodeInvalidParams  = -32602
	CodeInternal       = -32603
	// CodePermissionDenied: not the plugin's to do (another plugin's secret, a plugin
	// management command), or an older host's refusal of an undeclared permission.
	CodePermissionDenied = -32001
	// CodeUnavailable: the command is not available in that context (its message says why).
	CodeUnavailable = -32002
	// CodeConfirmationRequired: the command asks the user first; data is {"message": …}, with
	// "args" when only those arguments answer the question (InvokeParams.Confirm).
	CodeConfirmationRequired = -32003
	CodeNotFound             = -32004
	CodeRateLimited          = -32005
)

// MaxQueue bounds the bytes a Conn has queued for writing. A peer that stops reading
// fills it, and further writes fail with ErrQueueFull instead of blocking the writer.
const MaxQueue = 4 << 20

// MaxInflight bounds the incoming requests a Conn handles at once; one more is answered
// CodeRateLimited at once, so a peer that floods requests cannot pile up goroutines.
// MaxNotifications bounds the incoming notifications waiting for the handler, and
// MaxNotifyQueue their bytes; one over either is dropped. Refusals and drops are
// reported through OnIssue once per burst, then summed when the burst is over.
const (
	MaxInflight      = 64
	MaxNotifications = 4096
	MaxNotifyQueue   = 16 << 20
)

var (
	// ErrClosed is returned by calls on a closed Conn and by calls in flight when it
	// closes (the peer went away).
	ErrClosed = errors.New("pluginsdk: connection closed")
	// ErrQueueFull is returned when the outbound queue is full: the peer is not reading.
	ErrQueueFull = errors.New("pluginsdk: outbound queue full")
	// ErrTooLong is returned for a message over the line limit (ConnOptions.MaxLine).
	ErrTooLong = errors.New("pluginsdk: message over the line limit")
)

// Error is a JSON-RPC error object. Handlers return one (or wrap one with %w) to choose
// the code; any other error becomes CodeInternal. The message sent is the returned
// error's whole text.
type Error struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *Error) Error() string { return e.Message }

// NewError returns an *Error with a formatted message.
func NewError(code int, format string, a ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, a...)}
}

// ErrorCode returns err's JSON-RPC code: the *Error's, ErrClosed's CodeInternal, 0 for nil.
func ErrorCode(err error) int {
	var e *Error
	switch {
	case err == nil:
		return 0
	case errors.As(err, &e):
		return e.Code
	default:
		return CodeInternal
	}
}

// ConnOptions configures a Conn.
type ConnOptions struct {
	// Handle answers an incoming request. Each request runs on its own goroutine with a
	// context cancelled when the Conn closes. Nil answers every request with
	// CodeMethodNotFound.
	Handle func(ctx context.Context, method string, params json.RawMessage) (any, error)
	// Notify receives incoming notifications in order, on one goroutine. Nil drops them.
	Notify func(ctx context.Context, method string, params json.RawMessage)
	// MaxLine is the longest line read or written (default MaxLine).
	MaxLine int
	// MaxQueue bounds the outbound queue in bytes (default MaxQueue).
	MaxQueue int
	// MaxInflight and MaxNotifications bound incoming work (defaults MaxInflight,
	// MaxNotifications); MaxNotifyQueue bounds the waiting notifications' bytes.
	MaxInflight, MaxNotifications int
	// OnIssue is told about protocol problems: oversize or malformed lines, unknown
	// response ids, a full queue, a panicking handler. Nil ignores them.
	OnIssue func(msg string)
	// Answered, when set, is called after the response to an incoming request has been
	// queued (Serve stops after answering shutdown).
	Answered func(method string)
}

// wire is one JSON-RPC 2.0 message, any kind.
type wire struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *Error          `json:"error,omitempty"`
}

type response struct {
	result json.RawMessage
	err    error
}

type notification struct {
	method string
	params json.RawMessage
}

// Conn is one side of a newline-delimited JSON-RPC 2.0 connection. Reads, writes and
// incoming notifications each have their own goroutine, so the reader never blocks on
// a handler and a peer that stops reading cannot block a caller: writes go through a
// bounded queue.
type Conn struct {
	opts   ConnOptions
	w      io.Writer
	ctx    context.Context // cancelled when the Conn closes
	cancel context.CancelFunc
	nextID atomic.Int64
	// inflight holds a token per incoming request being handled.
	inflight chan struct{}

	mu      sync.Mutex
	pending map[int64]chan response
	err     error // why the Conn closed; nil while open
	done    chan struct{}

	qmu     sync.Mutex
	qcond   *sync.Cond
	queue   [][]byte
	qbytes  int
	qclosed bool
	wdone   chan struct{} // closed when the writer has drained the queue and exited

	nmu      sync.Mutex
	ncond    *sync.Cond
	nqueue   []notification
	nbytes   int
	ndropped int // notifications dropped since the queue was last empty
	nclosed  bool

	refused atomic.Int32 // requests refused since in-flight requests were last under half the limit
}

// NewConn starts a Conn reading r and writing w. It runs until r ends or Close.
func NewConn(r io.Reader, w io.Writer, opts ConnOptions) *Conn {
	if opts.MaxLine <= 0 {
		opts.MaxLine = MaxLine
	}
	if opts.MaxQueue <= 0 {
		opts.MaxQueue = MaxQueue
	}
	if opts.MaxInflight <= 0 {
		opts.MaxInflight = MaxInflight
	}
	if opts.MaxNotifications <= 0 {
		opts.MaxNotifications = MaxNotifications
	}
	c := &Conn{opts: opts, w: w, pending: map[int64]chan response{}, done: make(chan struct{}), wdone: make(chan struct{}),
		inflight: make(chan struct{}, opts.MaxInflight)}
	c.ctx, c.cancel = context.WithCancel(context.Background())
	c.qcond = sync.NewCond(&c.qmu)
	c.ncond = sync.NewCond(&c.nmu)
	go c.readLoop(r)
	go c.writeLoop()
	go c.notifyLoop()
	return c
}

// Done is closed when the Conn has closed: the peer's output ended, a write failed, or
// Close was called.
func (c *Conn) Done() <-chan struct{} { return c.done }

// Err is why the Conn closed (io.EOF when the peer's output ended), nil while open.
func (c *Conn) Err() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.err
}

// Close closes the Conn: calls in flight fail with ErrClosed and the writer exits once
// it has written what is queued. It does not close the underlying reader or writer.
func (c *Conn) Close() error {
	c.shutdown(ErrClosed)
	return nil
}

// Drained is closed once the writer has written everything queued before Close and
// exited (or failed). Wait on it, bounded, before exiting a process that just answered.
func (c *Conn) Drained() <-chan struct{} { return c.wdone }

func (c *Conn) issue(format string, a ...any) {
	if c.opts.OnIssue != nil {
		c.opts.OnIssue(fmt.Sprintf(format, a...))
	}
}

func (c *Conn) shutdown(cause error) {
	c.mu.Lock()
	if c.err != nil {
		c.mu.Unlock()
		return
	}
	c.err = cause
	pending := c.pending
	c.pending = map[int64]chan response{}
	close(c.done)
	c.mu.Unlock()
	for _, ch := range pending {
		ch <- response{err: ErrClosed}
	}
	c.cancel()
	c.qmu.Lock()
	c.qclosed = true
	c.qcond.Broadcast()
	c.qmu.Unlock()
	c.nmu.Lock()
	c.nclosed = true
	c.ncond.Broadcast()
	c.nmu.Unlock()
}

// Call sends a request and waits for its response, ctx, or the Conn closing. A
// JSON-RPC error comes back as *Error. result, when non-nil, receives the result.
func (c *Conn) Call(ctx context.Context, method string, params, result any) error {
	id := c.nextID.Add(1)
	ch := make(chan response, 1)
	c.mu.Lock()
	if c.err != nil {
		c.mu.Unlock()
		return ErrClosed
	}
	c.pending[id] = ch
	c.mu.Unlock()
	forget := func() {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
	}
	if err := c.send(wire{ID: json.RawMessage(strconv.FormatInt(id, 10)), Method: method}, params); err != nil {
		forget()
		return err
	}
	select {
	case r := <-ch:
		if r.err != nil {
			return r.err
		}
		if result != nil && len(r.result) > 0 {
			if err := json.Unmarshal(r.result, result); err != nil {
				return fmt.Errorf("pluginsdk: %s: decode result: %w", method, err)
			}
		}
		return nil
	case <-ctx.Done():
		forget()
		return ctx.Err()
	}
}

// Notify sends a notification.
func (c *Conn) Notify(method string, params any) error {
	return c.send(wire{Method: method}, params)
}

// Queued is how many bytes wait in the outbound queue: a sender with much to say (the
// host's event feed) holds back while the peer is behind instead of filling the queue.
func (c *Conn) Queued() int {
	c.qmu.Lock()
	defer c.qmu.Unlock()
	return c.qbytes
}

// send encodes m with params and queues it.
func (c *Conn) send(m wire, params any) error {
	if params != nil {
		raw, err := json.Marshal(params)
		if err != nil {
			return fmt.Errorf("pluginsdk: %s: encode params: %w", m.Method, err)
		}
		m.Params = raw
	}
	return c.enqueue(m)
}

func (c *Conn) enqueue(m wire) error {
	m.JSONRPC = "2.0"
	b, err := json.Marshal(m)
	if err != nil {
		return fmt.Errorf("pluginsdk: encode message: %w", err)
	}
	if len(b) > c.opts.MaxLine {
		return fmt.Errorf("%w: %d bytes, the limit is %d", ErrTooLong, len(b), c.opts.MaxLine)
	}
	b = append(b, '\n')
	c.qmu.Lock()
	defer c.qmu.Unlock()
	if c.qclosed {
		return ErrClosed
	}
	if c.qbytes+len(b) > c.opts.MaxQueue {
		c.issue("outbound queue full (%d bytes): the peer is not reading", c.qbytes)
		return ErrQueueFull
	}
	c.queue = append(c.queue, b)
	c.qbytes += len(b)
	c.qcond.Signal()
	return nil
}

func (c *Conn) writeLoop() {
	defer close(c.wdone)
	for {
		c.qmu.Lock()
		for len(c.queue) == 0 && !c.qclosed {
			c.qcond.Wait()
		}
		batch := c.queue
		c.queue = nil
		c.qmu.Unlock()
		if len(batch) == 0 {
			return // closed and drained
		}
		for _, b := range batch {
			if _, err := c.w.Write(b); err != nil {
				c.shutdown(fmt.Errorf("pluginsdk: write: %w", err))
				return
			}
			c.qmu.Lock()
			c.qbytes -= len(b)
			c.qmu.Unlock()
		}
	}
}

func (c *Conn) readLoop(r io.Reader) {
	sp := splitter{max: c.opts.MaxLine}
	br := bufio.NewReaderSize(r, 64<<10)
	buf := make([]byte, 64<<10)
	var lines [][]byte
	for {
		n, err := br.Read(buf)
		if n > 0 {
			skipped := sp.skipped
			lines = sp.split(lines[:0], buf[:n])
			if sp.skipped > skipped {
				c.issue("skipped a line over the %d byte limit", c.opts.MaxLine)
			}
			for _, l := range lines {
				c.dispatch(l)
			}
		}
		if err != nil {
			if rest := sp.rest(); rest != nil {
				c.dispatch(rest)
			}
			if errors.Is(err, io.EOF) {
				c.shutdown(io.EOF)
			} else {
				c.shutdown(fmt.Errorf("pluginsdk: read: %w", err))
			}
			return
		}
	}
}

func (c *Conn) dispatch(line []byte) {
	var m wire
	if err := json.Unmarshal(line, &m); err != nil {
		var te *json.UnmarshalTypeError
		if !errors.As(err, &te) {
			c.issue("malformed line: %v", err)
			return
		}
		// A JSON object with a field of the wrong type ("jsonrpc": 2, an error whose
		// code is a string): Unmarshal filled in what it could, so a request still gets
		// an answer and a call its failure instead of waiting for its timeout.
		c.issue("malformed line: %v", err)
		c.malformed(m, err)
		return
	}
	hasID := len(m.ID) > 0 && string(m.ID) != "null"
	switch {
	case m.Method != "" && hasID:
		select {
		case c.inflight <- struct{}{}:
			go func() {
				defer func() {
					<-c.inflight
					if len(c.inflight) < c.opts.MaxInflight/2 {
						if n := c.refused.Swap(0); n > 1 {
							c.issue("refused %d requests while %d were in flight", n, c.opts.MaxInflight)
						}
					}
				}()
				c.answer(m)
			}()
		default:
			if c.refused.Add(1) == 1 {
				c.issue("refused %s: %d requests in flight", m.Method, c.opts.MaxInflight)
			}
			out := wire{ID: m.ID, Error: &Error{Code: CodeRateLimited, Message: fmt.Sprintf("too many requests in flight (at most %d): wait for answers", c.opts.MaxInflight)}}
			if err := c.enqueue(out); err != nil && !errors.Is(err, ErrClosed) {
				c.issue("answer %s: %v", m.Method, err)
			}
		}
	case m.Method != "":
		c.nmu.Lock()
		switch {
		case c.nclosed:
		case len(c.nqueue) >= c.opts.MaxNotifications || c.nbytes+len(m.Params) > MaxNotifyQueue:
			c.ndropped++
			first, waiting := c.ndropped == 1, len(c.nqueue)
			c.nmu.Unlock()
			if first {
				c.issue("dropping notifications: %d waiting to be handled (the first dropped: %s)", waiting, m.Method)
			}
			return
		default:
			c.nqueue = append(c.nqueue, notification{method: m.Method, params: m.Params})
			c.nbytes += len(m.Params)
			c.ncond.Signal()
		}
		c.nmu.Unlock()
	case hasID:
		id, err := strconv.ParseInt(string(m.ID), 10, 64)
		c.mu.Lock()
		ch, ok := c.pending[id]
		delete(c.pending, id)
		c.mu.Unlock()
		if err != nil || !ok {
			c.issue("response to unknown id %s", m.ID)
			return
		}
		if m.Error != nil {
			ch <- response{err: m.Error}
		} else {
			ch <- response{result: m.Result}
		}
	default:
		c.issue("line is neither a request, a notification nor a response")
	}
}

// malformed handles a line Unmarshal could only partly decode (a field of the wrong
// type): a request is answered with CodeInvalidRequest, a response fails its call.
func (c *Conn) malformed(m wire, err error) {
	hasID := len(m.ID) > 0 && string(m.ID) != "null"
	switch {
	case !hasID:
	case m.Method != "":
		c.reply(m, NewError(CodeInvalidRequest, "%s: invalid request: %v", m.Method, err))
	default:
		id, perr := strconv.ParseInt(string(m.ID), 10, 64)
		c.mu.Lock()
		ch, ok := c.pending[id]
		delete(c.pending, id)
		c.mu.Unlock()
		if perr == nil && ok {
			ch <- response{err: NewError(CodeInvalidRequest, "malformed response: %v", err)}
		}
	}
}

// reply sends an error response to request m.
func (c *Conn) reply(m wire, e *Error) {
	if err := c.enqueue(wire{ID: m.ID, Error: e}); err != nil && !errors.Is(err, ErrClosed) {
		c.issue("answer %s: %v", m.Method, err)
	}
}

// answer runs the handler for request m and sends its response.
func (c *Conn) answer(m wire) {
	result, err := c.handle(m)
	out := wire{ID: m.ID}
	if err != nil {
		// A wrapped *Error keeps its code and data; the message is the whole chain's, so
		// fmt.Errorf("sending the log: %w", err) reaches the peer with its context.
		out.Error = &Error{Code: CodeInternal, Message: err.Error()}
		if e := (*Error)(nil); errors.As(err, &e) {
			out.Error.Code, out.Error.Data = e.Code, e.Data
		}
	} else {
		if result == nil {
			result = struct{}{}
		}
		raw, merr := json.Marshal(result)
		if merr != nil {
			out.Error = &Error{Code: CodeInternal, Message: "encode result: " + merr.Error()}
		} else {
			out.Result = raw
		}
	}
	err = c.enqueue(out)
	if errors.Is(err, ErrTooLong) && out.Result != nil {
		// The result does not fit a line: the peer still gets an answer.
		c.issue("answer %s: %v", m.Method, err)
		out.Result, out.Error = nil, &Error{Code: CodeInternal, Message: fmt.Sprintf("%s: the result is over the %d byte line limit", m.Method, c.opts.MaxLine)}
		err = c.enqueue(out)
	}
	if err != nil && !errors.Is(err, ErrClosed) {
		c.issue("answer %s: %v", m.Method, err)
	}
	if c.opts.Answered != nil {
		c.opts.Answered(m.Method)
	}
}

func (c *Conn) handle(m wire) (result any, err error) {
	if c.opts.Handle == nil {
		return nil, NewError(CodeMethodNotFound, "method %q not found", m.Method)
	}
	defer func() {
		if r := recover(); r != nil {
			c.issue("handler for %s panicked: %v\n%s", m.Method, r, debug.Stack())
			result, err = nil, NewError(CodeInternal, "%s: internal error", m.Method)
		}
	}()
	return c.opts.Handle(c.ctx, m.Method, m.Params)
}

func (c *Conn) notifyLoop() {
	for {
		c.nmu.Lock()
		for len(c.nqueue) == 0 && !c.nclosed {
			c.ncond.Wait()
		}
		if c.nclosed && len(c.nqueue) == 0 {
			c.nmu.Unlock()
			return
		}
		n := c.nqueue[0]
		c.nqueue[0] = notification{}
		c.nqueue = c.nqueue[1:]
		c.nbytes -= len(n.params)
		dropped := 0
		if len(c.nqueue) == 0 {
			dropped, c.ndropped = c.ndropped, 0
		}
		c.nmu.Unlock()
		if dropped > 0 {
			c.issue("dropped %d notifications while the queue was full", dropped)
		}
		c.notifyOne(n)
	}
}

func (c *Conn) notifyOne(n notification) {
	if c.opts.Notify == nil {
		return
	}
	defer func() {
		if r := recover(); r != nil {
			c.issue("notification handler for %s panicked: %v\n%s", n.method, r, debug.Stack())
		}
	}()
	c.opts.Notify(c.ctx, n.method, n.params)
}
