//go:build go1.25

// testing/synctest is newer than the Go that go.mod asks of plugins.

package pluginsdk

import (
	"context"
	"encoding/json"
	"io"
	"sync/atomic"
	"testing"
	"testing/synctest"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// connect returns the plugin's end of a connection to a host with these options.
func connect(t *testing.T, host hostkit.ConnOptions) *hostkit.Conn {
	t.Helper()
	fromHost, toPlugin := io.Pipe()
	fromPlugin, toHost := io.Pipe()
	plugin := hostkit.NewConn(fromHost, toHost, hostkit.ConnOptions{})
	other := hostkit.NewConn(fromPlugin, toPlugin, host)
	t.Cleanup(func() {
		_ = plugin.Close()
		_ = other.Close()
		_ = toHost.Close()
		_ = toPlugin.Close()
	})
	return plugin
}

// A plugin that keeps the host busy with other requests loses no watch to it, and leaves none
// behind at the host.
func TestWatchWhileTheHostIsBusy(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const room = 3
		busy := make(chan struct{})
		values := make(chan hostkit.DataValue)
		over := make(chan struct{})
		var ended atomic.Bool
		client := connect(t, hostkit.ConnOptions{MaxInflight: room, Handle: func(_ context.Context, method string, _ json.RawMessage) (any, error) {
			switch method {
			case "other":
				<-busy
			case hostkit.MethodDataWatch:
				return hostkit.DataWatchRef{Watch: "w"}, nil
			case hostkit.MethodDataNext:
				select {
				case v := <-values:
					return v, nil
				case <-over:
					return nil, hostkit.DataError(pageapi.NotFound, "it has ended")
				}
			case hostkit.MethodDataUnwatch:
				ended.Store(true)
				close(over)
			}
			return struct{}{}, nil
		}})
		h := newHost(client)
		// others takes all the room there is, until it is released.
		others := func(n int) {
			for range n {
				go func() { _ = client.Call(t.Context(), "other", nil, nil) }()
			}
			synctest.Wait()
		}
		release := func(n int) {
			for range n {
				busy <- struct{}{}
			}
			synctest.Wait()
		}

		ctx, cancel := context.WithCancel(t.Context())
		updates, err := Watch(ctx, h, pageapi.PRList, pageapi.PRListArgs{})
		if err != nil {
			t.Fatal(err)
		}
		others(room - 1)
		values <- hostkit.DataValue{Data: json.RawMessage(`{}`)}
		others(1) // in the place of the request for the next value, or refused beside it
		if u, ok := <-updates; !ok || u.Err != nil {
			t.Fatalf("first: %v, open %v", u.Err, ok)
		}
		release(1)
		values <- hostkit.DataValue{Data: json.RawMessage(`{}`)}
		if u, ok := <-updates; !ok || u.Err != nil {
			t.Fatalf("second: %v, open %v", u.Err, ok)
		}

		synctest.Wait()
		others(1)
		cancel()
		synctest.Wait()
		if ended.Load() {
			t.Fatal("the host had room after all")
		}
		release(1)
		for range updates { // it closes once the host has ended the watch
		}
		if !ended.Load() {
			t.Error("the watch goes on at the host")
		}
		close(busy)
	})
}
