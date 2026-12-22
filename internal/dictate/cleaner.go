package dictate

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"
)

// Cleaner is the clean-up model as the engine holds it. Its methods are called from one
// goroutine, not the server's loop: Whisper may be on the next phrase while this one is
// cleaned up.
type Cleaner interface {
	// Load loads the model of a folder and warms it up.
	Load(dir string) error
	// Unload frees it. A no-op when nothing is loaded.
	Unload()
	// CleanUp is text cleaned up, with the words of terms kept. It returns once ctx is done. Its
	// error says nothing of text.
	CleanUp(ctx context.Context, text string, terms []string) (string, error)
}

var errNoCleaner = errors.New("the clean-up model is not loaded")

// cleaning runs a Cleaner beside the loop. The model comes and goes with Whisper's, so memory
// pressure frees both, and a load brings both back; the daemon only says where it is.
type cleaning struct {
	model Cleaner
	reply func(id int64, res CleanUpResult, err error)
	log   *slog.Logger

	mu sync.Mutex
	// dir is the model's folder ("" for none), and resident whether Whisper is loaded.
	dir      string
	resident bool
	// gen counts the times what is wanted changed, so a load that failed is tried again then.
	gen   int
	calls []Message
	wake  chan struct{}
}

func newCleaning(model Cleaner, enc *Encoder, log *slog.Logger) *cleaning {
	c := &cleaning{model: model, log: log, wake: make(chan struct{}, 1)}
	c.reply = func(id int64, res CleanUpResult, err error) {
		if err != nil {
			_ = enc.ReplyError(id, err)
			return
		}
		_ = enc.Reply(id, res)
	}
	return c
}

func (c *cleaning) change(f func()) {
	c.mu.Lock()
	f()
	c.mu.Unlock()
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

// use says which model to use from now on.
func (c *cleaning) use(dir string) {
	c.change(func() {
		if c.dir != dir {
			c.dir = dir
			c.gen++
		}
	})
}

// follow says whether Whisper is loaded.
func (c *cleaning) follow(resident bool) {
	c.change(func() {
		if c.resident != resident {
			c.resident = resident
			c.gen++
		}
	})
}

// ask queues a clean_up request; its reply comes from run.
func (c *cleaning) ask(m Message) { c.change(func() { c.calls = append(c.calls, m) }) }

// run loads and unloads the model and answers the requests, until ctx ends.
func (c *cleaning) run(ctx context.Context) {
	defer c.model.Unload()
	var loaded bool
	var done int // the gen acted on
	for {
		c.mu.Lock()
		dir, gen, calls := c.dir, c.gen, c.calls
		if !c.resident {
			dir = ""
		}
		c.calls = nil
		c.mu.Unlock()
		if gen != done {
			done = gen
			c.model.Unload()
			loaded = dir != "" && c.load(dir)
		}
		for _, m := range calls {
			res, err := c.answer(ctx, m, loaded)
			c.reply(*m.ID, res, err)
		}
		select {
		case <-c.wake:
		case <-ctx.Done():
			return
		}
	}
}

func (c *cleaning) load(dir string) bool {
	start := time.Now()
	if err := c.model.Load(dir); err != nil {
		c.log.Warn("dictate: the clean-up model did not load", "err", err)
		return false
	}
	c.log.Info("dictate: clean-up model loaded", "load_ms", time.Since(start).Milliseconds())
	return true
}

func (c *cleaning) answer(ctx context.Context, m Message, loaded bool) (CleanUpResult, error) {
	if !loaded {
		return CleanUpResult{}, errNoCleaner
	}
	var p CleanUpParams
	if err := json.Unmarshal(m.Params, &p); err != nil {
		return CleanUpResult{}, errors.New("bad params")
	}
	ctx, cancel := context.WithTimeout(ctx, CleanUpWait)
	defer cancel()
	start := time.Now()
	text, err := c.model.CleanUp(ctx, p.Text, p.Terms)
	c.log.Debug("dictate: cleaned up", "chars", len(p.Text), "written", len(text), "us", time.Since(start).Microseconds(), "err", err)
	return CleanUpResult{Text: text}, err
}
