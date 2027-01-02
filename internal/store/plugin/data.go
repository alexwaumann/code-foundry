package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// The app's resources for those who have no page: a plugin's backend (data/read, data/watch,
// data/next and data/unwatch, behind the SDK's Read and Watch) and the command line (ReadData,
// WatchData). They join the same producers as pages do (resources.go), so who watches what a
// page watches costs nothing more.

const (
	// maxBackendWatches is how many watches a plugin's backend may have at a time. One process
	// serves all of the plugin's tabs and what it does on its own, so it has more than a page.
	maxBackendWatches = 128
	// maxCallerWatches is how many the command line may have at a time: all that one thread
	// runs, or all that the user runs outside of threads.
	maxCallerWatches = 64
	// dataHighWater is how many bytes may wait for a plugin to read them when another value is
	// added. One that is longer waits until nothing else does.
	dataHighWater = 1 << 20
	// dataPause is between two looks at how much still waits.
	dataPause = 10 * time.Millisecond
)

func init() {
	hostMethods[hostkit.MethodDataRead] = (*actor).dataRead
	hostMethods[hostkit.MethodDataWatch] = (*actor).dataWatch
	hostMethods[hostkit.MethodDataNext] = (*actor).dataNext
	hostMethods[hostkit.MethodDataUnwatch] = (*actor).dataUnwatch
}

// DataCall is a read or a watch by somebody at the command line.
type DataCall struct {
	Resource string
	// Args is the argument object as JSON, "" for none.
	Args string
	// Select are the paths of the fields wanted, none for all of them.
	Select []string
	// Thread is the one that the caller is about, for a resource that has a thread among its
	// arguments when Args names none. "" for none.
	Thread string
	// By is who asks: threads are kept from some resources, and one has so many watches.
	By command.Asker
}

// ReadData answers a resource once. The daemon's own door has checked who calls; whoever may
// call the daemon may read all of them, but for the few that threads are kept from (ThreadGuard).
//
// The command line gets the whole value, however long: MaxReadBytes is what fits through a
// page's window, and maxHeldBytes what a watch holds, and a read for the command line has
// neither. So `thread list` of many threads with long reports prints them all, as its --json
// is the read's.
func (m *Manager) ReadData(ctx context.Context, c DataCall) ResourceSnapshot {
	if err := m.checkCaller(c.Resource, c.By, false); err != nil {
		return ResourceSnapshot{Err: err}
	}
	r, err := m.resource(c.Resource, c.call())
	if err != nil {
		return ResourceSnapshot{Err: err}
	}
	data, err := r.produce(ctx)
	if err != nil {
		return resourceResult(nil, err)
	}
	return r.selection.project(ResourceSnapshot{Data: data})
}

// WatchData gives a resource's value and each later one that is different in what is selected,
// until ctx ends.
func (m *Manager) WatchData(ctx context.Context, c DataCall) (<-chan ResourceSnapshot, error) {
	if err := m.checkCaller(c.Resource, c.By, true); err != nil {
		return nil, err
	}
	return m.watchResource(ctx, c.Resource, c.call(), resourceOwner{caller: fmt.Sprintf("agent %t, thread %q", c.By.Agent, c.By.Thread)})
}

// PrefetchData reads a resource for the next page that reads or watches the same, and keeps all
// of it (prefetchResource): the window's own, for a tab that it is about to open. Thread is that
// tab's, which the page's reads are of.
func (m *Manager) PrefetchData(ctx context.Context, c DataCall) error {
	if err := m.checkCaller(c.Resource, c.By, false); err != nil {
		return err
	}
	return m.prefetchResource(ctx, c.Resource, c.call())
}

func (c DataCall) call() pageCall {
	args := c.Args
	if args == "" {
		args = "{}"
	}
	call := pageCall{args: args, fields: c.Select, thread: c.Thread, pageless: true, by: c.By}
	if c.By.Agent {
		call.readers = []string{c.By.Thread}
	}
	return call
}

// checkCaller refuses what only a page can read, what is no resource at all, and what a thread
// that asks may not have. The zero by is in no thread.
func (m *Manager) checkCaller(name string, by command.Asker, watch bool) error {
	op, ok := m.operations[name]
	if !ok {
		return fmt.Errorf("%w: there is no resource %q%s", ErrInvalidArgument, name, NowCalled(name))
	}
	if err := op.CheckCaller(watch); err != nil {
		return fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	g := m.providers[name].guard
	switch {
	case g == nil:
		return nil
	case by.Outside:
		return keptFromPages(name)
	case by != (command.Asker{}):
		return g.CheckThread(by.Thread)
	}
	return nil
}

// NowCalled is what a name from before 1.0.0 is called now, after a semicolon, for a page or a
// plugin built for an earlier version: "" for any other name. Every refusal of a name that is
// no read says it, so that an old read answers as an old command does (command.WhyGone).
func NowCalled(name string) string {
	if why := command.WhyGone(name); why != "" {
		return "; " + why
	}
	return ""
}

// keptFromPages refuses a page or a plugin what threads are kept from (ThreadGuard): what the
// user and Ember say to each other is for them, the window and the user's own terminal.
func keptFromPages(name string) error {
	return pageapi.Errorf(pageapi.Invalid, "%s is for the user and Ember alone: a page or a plugin cannot read it", name)
}

// limit is how many watches the owner may have at a time.
func (o resourceOwner) limit() int {
	switch {
	case o.backend != nil:
		return maxBackendWatches
	case o.caller != "":
		return maxCallerWatches
	}
	return maxWatches
}

// full is the refusal of one watch more than that.
func (o resourceOwner) full() error {
	switch {
	case o.backend != nil:
		return pageapi.Errorf(pageapi.TooMany, "%w: the plugin already has %d watches: end those it has no use for", ErrFailedPrecondition, o.limit())
	case o.caller != "":
		return pageapi.Errorf(pageapi.TooMany, "%w: there are already %d watches from here: end those nobody reads", ErrFailedPrecondition, o.limit())
	}
	return errTooManyWatches
}

// backendData is what one run of a plugin's process watches. It ends with that process.
type backendData struct {
	conn *hostkit.Conn
	ctx  context.Context
	stop context.CancelFunc
	// turn is taken from when an answer with a value may be queued for the plugin until it is.
	turn chan struct{}

	mu      sync.Mutex
	next    int
	watches map[string]*backendWatch
}

type backendWatch struct {
	values <-chan ResourceSnapshot
	stop   context.CancelFunc
}

func newBackendData() *backendData {
	ctx, stop := context.WithCancel(context.Background())
	return &backendData{ctx: ctx, stop: stop, turn: make(chan struct{}, 1), watches: map[string]*backendWatch{}}
}

// room waits until an answer of n bytes fits. Each value can be large, and a plugin that reads
// many at a time would fill the queue to it, which is how the host tells one that has stopped
// reading. So one answer enters the queue at a time (answered), when most of what is before it
// has been read.
func (d *backendData) room(ctx context.Context, n int) {
	select {
	case d.turn <- struct{}{}:
	case <-ctx.Done():
		return
	}
	for queued := d.conn.Queued(); queued > 0 && queued+n > dataHighWater; queued = d.conn.Queued() {
		select {
		case <-ctx.Done():
			return
		case <-time.After(dataPause):
		}
	}
}

// answered gives the turn to the next once the answer to method is queued (ConnOptions).
func (d *backendData) answered(method string) {
	if method != hostkit.MethodDataRead && method != hostkit.MethodDataNext {
		return
	}
	select {
	case <-d.turn:
	default:
	}
}

// startData and endData are for the plugin's run: from when its requests can be served until
// its process is over.
func (a *actor) startData(d *backendData, conn *hostkit.Conn) {
	a.mu.Lock()
	defer a.mu.Unlock()
	d.conn = conn
	a.data = d
}

func (a *actor) endData() {
	a.mu.Lock()
	d := a.data
	a.data = nil
	a.mu.Unlock()
	if d != nil {
		d.stop()
	}
}

func (a *actor) backend() (*backendData, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.data == nil {
		return nil, hostkit.DataError(pageapi.Unavailable, "the plugin is not running")
	}
	return a.data, nil
}

// dataCall is the resource and the arguments of params.
func (a *actor) dataCall(method string, params json.RawMessage) (string, pageCall, error) {
	p, err := decodeParams[pluginsdk.DataParams](method, params)
	if err != nil {
		return "", pageCall{}, err
	}
	by := command.Asker{Outside: true, Plugin: a.name} // a plugin
	if err := a.m.checkCaller(p.Resource, by, method == hostkit.MethodDataWatch); err != nil {
		return "", pageCall{}, dataError(err)
	}
	return p.Resource, DataCall{Args: string(p.Args), Select: p.Select, By: by}.call(), nil
}

func dataError(err error) error {
	return hostkit.DataError(ReadErrorCode(err), PageErrorText(err))
}

func (a *actor) dataRead(ctx context.Context, params json.RawMessage) (any, error) {
	d, err := a.backend()
	if err != nil {
		return nil, err
	}
	var s ResourceSnapshot
	defer func() { d.room(ctx, len(s.Data)) }()
	op, call, err := a.dataCall(hostkit.MethodDataRead, params)
	if err != nil {
		return nil, err
	}
	if s = a.m.readResource(ctx, op, call); s.Err != nil {
		return nil, dataError(s.Err)
	}
	return hostkit.DataValue{Data: s.Data}, nil
}

func (a *actor) dataWatch(_ context.Context, params json.RawMessage) (any, error) {
	d, err := a.backend()
	if err != nil {
		return nil, err
	}
	op, call, err := a.dataCall(hostkit.MethodDataWatch, params)
	if err != nil {
		return nil, err
	}
	ctx, stop := context.WithCancel(d.ctx)
	values, err := a.m.watchResource(ctx, op, call, resourceOwner{backend: d})
	if err != nil {
		stop()
		return nil, dataError(err)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.next++
	id := "watch-" + strconv.Itoa(d.next)
	d.watches[id] = &backendWatch{values: values, stop: stop}
	return hostkit.DataWatchRef{Watch: id}, nil
}

// dataNext waits for the watch's next value. Until the plugin asks for it, the newest is in the
// watch's mailbox, so there is never more than one on its way to a plugin that is slow.
func (a *actor) dataNext(ctx context.Context, params json.RawMessage) (any, error) {
	d, err := a.backend()
	if err != nil {
		return nil, err
	}
	var s ResourceSnapshot
	defer func() { d.room(ctx, len(s.Data)) }()
	ref, err := decodeParams[hostkit.DataWatchRef](hostkit.MethodDataNext, params)
	if err != nil {
		return nil, err
	}
	d.mu.Lock()
	w, ok := d.watches[ref.Watch]
	d.mu.Unlock()
	if ok {
		select {
		case s, ok = <-w.values:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if !ok {
		return nil, hostkit.DataError(pageapi.NotFound, fmt.Sprintf("there is no watch %q, or it has ended", ref.Watch))
	}
	if s.Err != nil {
		return hostkit.DataValue{Data: s.Data, Error: PageErrorText(s.Err), Code: ReadErrorCode(s.Err)}, nil
	}
	return hostkit.DataValue{Data: s.Data}, nil
}

func (a *actor) dataUnwatch(_ context.Context, params json.RawMessage) (any, error) {
	d, err := a.backend()
	if err != nil {
		return nil, err
	}
	ref, err := decodeParams[hostkit.DataWatchRef](hostkit.MethodDataUnwatch, params)
	if err != nil {
		return nil, err
	}
	d.mu.Lock()
	w, ok := d.watches[ref.Watch]
	d.mu.Unlock()
	if !ok {
		return struct{}{}, nil
	}
	w.stop()
	for range w.values { // it closes when the watch no longer counts, so that a plugin can start another
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.watches, ref.Watch)
	return struct{}{}, nil
}
