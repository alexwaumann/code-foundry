package shot

import (
	"bytes"
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// png is a PNG's signature and a little body: the broker checks the signature only.
func png(n int) []byte { return append(bytes.Clone(pngMagic), make([]byte, n)...) }

// pub is a host's answer.
func pub(id string, png []byte, reason string, contentHeight int) *v1.PublishShotRequest {
	return &v1.PublishShotRequest{Id: id, Png: png, Error: reason, ContentHeight: int32(contentHeight)}
}

// next is the capturer's next request, or a failure after a second.
func next(t *testing.T, reqs <-chan *v1.ShotRequest) *v1.ShotRequest {
	t.Helper()
	select {
	case r := <-reqs:
		return r
	case <-t.Context().Done():
		t.Fatal("the test ended before a request reached the capturer")
		return nil
	}
}

// The broker's clock in a test, so a slow machine cannot run past a limit: never ends no
// wait, now ends each at once.
func never(time.Duration) <-chan time.Time { return nil }

func now(time.Duration) <-chan time.Time {
	c := make(chan time.Time, 1)
	c <- time.Time{}
	return c
}

func TestShoot(t *testing.T) {
	tests := []struct {
		name string
		// capture plays the capturer: it gets the broker, its requests and its disconnect.
		capture func(t *testing.T, b *Broker, reqs <-chan *v1.ShotRequest, disconnect func())
		clock   func(time.Duration) <-chan time.Time // nil: never
		noCap   bool
		want    Result
		wantErr error
	}{
		{name: "no capturer", noCap: true, wantErr: ErrNoCapturer},
		{name: "the PNG comes back with the content height", capture: func(t *testing.T, b *Broker, reqs <-chan *v1.ShotRequest, _ func()) {
			r := next(t, reqs)
			if r.GetWidth() != 420 || r.GetInstance() != "hello/main/global" || r.GetId() == "" {
				t.Errorf("request %v", r)
			}
			if err := b.Publish(pub(r.GetId(), png(4), "", 1640)); err != nil {
				t.Errorf("publish: %v", err)
			}
		}, want: Result{PNG: png(4), ContentHeight: 1640}},
		{name: "the app's reason", capture: func(t *testing.T, b *Broker, reqs <-chan *v1.ShotRequest, _ func()) {
			if err := b.Publish(pub(next(t, reqs).GetId(), nil, "the surface sent no view", 0)); err != nil {
				t.Errorf("publish: %v", err)
			}
		}, wantErr: &CaptureError{Reason: "the surface sent no view"}},
		// The clock ends the wait at once, and the capturer never answers.
		{name: "timeout", clock: now, capture: func(*testing.T, *Broker, <-chan *v1.ShotRequest, func()) {}, wantErr: ErrTimeout},
		{name: "oversize PNG fails the publish and the shot", capture: func(t *testing.T, b *Broker, reqs <-chan *v1.ShotRequest, _ func()) {
			if err := b.Publish(pub(next(t, reqs).GetId(), png(2000), "", 10)); !errors.Is(err, ErrTooLarge) {
				t.Errorf("publish: %v, want ErrTooLarge", err)
			}
		}, wantErr: ErrTooLarge},
		{name: "not a PNG", capture: func(t *testing.T, b *Broker, reqs <-chan *v1.ShotRequest, _ func()) {
			if err := b.Publish(pub(next(t, reqs).GetId(), []byte("GIF89a"), "", 10)); !errors.Is(err, ErrNotPNG) {
				t.Errorf("publish: %v, want ErrNotPNG", err)
			}
		}, wantErr: ErrNotPNG},
		{name: "the capturer disconnects mid-request", capture: func(t *testing.T, _ *Broker, reqs <-chan *v1.ShotRequest, disconnect func()) {
			next(t, reqs)
			disconnect()
		}, wantErr: ErrGone},
		{name: "a new capturer replaces the one owing the answer", capture: func(t *testing.T, b *Broker, reqs <-chan *v1.ShotRequest, _ func()) {
			next(t, reqs)
			_, _, disconnect := b.Connect()
			t.Cleanup(disconnect)
		}, wantErr: ErrGone},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			clock := tt.clock
			if clock == nil {
				clock = never
			}
			b := New(WithClock(clock), WithMaxPNG(1024))
			if !tt.noCap {
				reqs, _, disconnect := b.Connect()
				t.Cleanup(disconnect)
				go tt.capture(t, b, reqs, disconnect)
			}
			got, err := b.Shoot(context.Background(), &v1.ShotRequest{Instance: "hello/main/global", Width: 420, Height: 900})
			var ce *CaptureError
			switch {
			case errors.As(tt.wantErr, &ce):
				var got *CaptureError
				if !errors.As(err, &got) || got.Reason != ce.Reason {
					t.Fatalf("err = %v, want the app's %q", err, ce.Reason)
				}
			case !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if !bytes.Equal(got.PNG, tt.want.PNG) || got.ContentHeight != tt.want.ContentHeight {
				t.Errorf("result %v, want %v", got, tt.want)
			}
		})
	}
}

// A page check is answered by its report, with or without a PNG, and waits its settle time
// on top of the broker's own: the test's clock is asked for that wait, and never ends it.
func TestShootPageCheck(t *testing.T) {
	report := &v1.PageCheckReport{Loaded: true, Height: 312, Problems: []*v1.PageCheckProblem{{Kind: "script", Message: "x is not defined"}}}
	tests := []struct {
		name    string
		answer  func(id string) *v1.PublishShotRequest
		want    Result
		wantErr error
	}{
		{name: "report alone", answer: func(id string) *v1.PublishShotRequest {
			return &v1.PublishShotRequest{Id: id, PageReport: report, ContentHeight: 312}
		}, want: Result{PageReport: report, ContentHeight: 312}},
		{name: "report and PNG", answer: func(id string) *v1.PublishShotRequest {
			return &v1.PublishShotRequest{Id: id, PageReport: report, Png: png(3)}
		}, want: Result{PageReport: report, PNG: png(3)}},
		{name: "a PNG alone is no answer", answer: func(id string) *v1.PublishShotRequest {
			return &v1.PublishShotRequest{Id: id, Png: png(3)}
		}, wantErr: ErrEmpty},
		{name: "not a PNG beside the report", answer: func(id string) *v1.PublishShotRequest {
			return &v1.PublishShotRequest{Id: id, PageReport: report, Png: []byte("GIF89a")}
		}, wantErr: ErrNotPNG},
		{name: "the app's reason", answer: func(id string) *v1.PublishShotRequest {
			return &v1.PublishShotRequest{Id: id, Error: "the page window is gone"}
		}, wantErr: &CaptureError{Reason: "the page window is gone"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// The broker's 200 ms and the page's 400 ms settle time.
			clock := func(d time.Duration) <-chan time.Time {
				if d != 600*time.Millisecond {
					t.Errorf("waits %s, want 600ms", d)
				}
				return nil
			}
			b := New(WithTimeout(200*time.Millisecond), WithClock(clock), WithMaxPNG(1024))
			reqs, _, disconnect := b.Connect()
			t.Cleanup(disconnect)
			go func() {
				r := next(t, reqs)
				if r.GetPage().GetPath() != "/p/board.html" {
					t.Errorf("request %v", r)
				}
				_ = b.Publish(tt.answer(r.GetId()))
			}()
			got, err := b.Shoot(context.Background(), &v1.ShotRequest{Width: 720, Height: 2400, Page: &v1.PageShot{Path: "/p/board.html", SettleMs: 400}})
			var ce *CaptureError
			switch {
			case errors.As(tt.wantErr, &ce):
				var got *CaptureError
				if !errors.As(err, &got) || got.Reason != ce.Reason {
					t.Fatalf("err = %v, want the app's %q", err, ce.Reason)
				}
			case !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if !bytes.Equal(got.PNG, tt.want.PNG) || got.ContentHeight != tt.want.ContentHeight || got.PageReport != tt.want.PageReport {
				t.Errorf("result %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestPublishUnknownID(t *testing.T) {
	b := New()
	for _, id := range []string{"", "shot-nope"} {
		if err := b.Publish(pub(id, png(1), "", 0)); !errors.Is(err, ErrUnknownID) {
			t.Errorf("Publish(%q) = %v, want ErrUnknownID", id, err)
		}
	}
	// A late answer to a shot that timed out finds no one. The broker's own timer: nothing
	// answers in time, however slow the machine.
	b = New(WithTimeout(20 * time.Millisecond))
	reqs, _, disconnect := b.Connect()
	defer disconnect()
	if _, err := b.Shoot(context.Background(), &v1.ShotRequest{}); !errors.Is(err, ErrTimeout) {
		t.Fatalf("shoot: %v", err)
	}
	if err := b.Publish(pub(next(t, reqs).GetId(), png(1), "", 0)); !errors.Is(err, ErrUnknownID) {
		t.Errorf("late publish = %v, want ErrUnknownID", err)
	}
}

// Two shots at once each get their own answer, whatever order the capturer answers in.
func TestTwoShotsAtOnce(t *testing.T) {
	b := New(WithClock(never))
	reqs, _, disconnect := b.Connect()
	defer disconnect()
	var wg sync.WaitGroup
	got := make([]Result, 2)
	errs := make([]error, 2)
	for i := range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got[i], errs[i] = b.Shoot(context.Background(), &v1.ShotRequest{Width: int32(300 + i)})
		}()
	}
	r1, r2 := next(t, reqs), next(t, reqs)
	if r1.GetId() == r2.GetId() {
		t.Fatalf("both requests have id %s", r1.GetId())
	}
	// Answer in reverse, each with its width as the content height.
	for _, r := range []*v1.ShotRequest{r2, r1} {
		if err := b.Publish(pub(r.GetId(), png(1), "", int(r.GetWidth()))); err != nil {
			t.Fatal(err)
		}
	}
	wg.Wait()
	for i := range 2 {
		if errs[i] != nil || got[i].ContentHeight != 300+i {
			t.Errorf("shot %d: %v, %v", i, got[i], errs[i])
		}
	}
}

func TestBusyAndCancelled(t *testing.T) {
	b := New(WithClock(never))
	_, _, disconnect := b.Connect()
	defer disconnect()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	// queueLen requests sit unread; each ends with its caller's context.
	for range queueLen {
		if _, err := b.Shoot(ctx, &v1.ShotRequest{}); !errors.Is(err, context.Canceled) {
			t.Fatalf("shoot: %v, want context.Canceled", err)
		}
	}
	if _, err := b.Shoot(ctx, &v1.ShotRequest{}); !errors.Is(err, ErrBusy) {
		t.Errorf("shoot past the queue: %v, want ErrBusy", err)
	}
}

func TestConnected(t *testing.T) {
	b := New()
	if b.Connected() {
		t.Fatal("connected before Connect")
	}
	_, gone1, disconnect1 := b.Connect()
	_, gone2, disconnect2 := b.Connect()
	select {
	case <-gone1:
	default:
		t.Error("the first capturer was not told it was replaced")
	}
	disconnect1() // the replaced one leaving does not disconnect the new one
	if !b.Connected() {
		t.Error("the second capturer was dropped by the first's disconnect")
	}
	disconnect2()
	disconnect2()
	if b.Connected() {
		t.Error("connected after the last disconnect")
	}
	select {
	case <-gone2:
	default:
		t.Error("gone not closed on disconnect")
	}
}
