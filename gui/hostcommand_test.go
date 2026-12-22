package main

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"
)

func TestHostCommandsShow(t *testing.T) {
	type answer struct {
		result string
		err    error
	}
	unavailable := answer{err: errors.New("no app window to show the form in")}
	for _, tt := range []struct {
		name    string
		answers []answer // the last one stays
		tries   int      // 0: until the time is up
	}{
		{"the page is there", []answer{{result: `{"windows":1,"receivers":2}`}}, 1},
		{"it says nothing of windows", []answer{{}}, 1},
		{"no window yet, refused", []answer{unavailable, unavailable, {}}, 3},
		{"no window yet, said in the result", []answer{{result: `{"windows":0,"receivers":1}`}, {result: `{"windows":1,"receivers":2}`}}, 2},
		{"never", []answer{unavailable}, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var log strings.Builder
			tries := 0
			h := &hostCommands{
				invoke: func(_ context.Context, name string, args map[string]string) (string, error) {
					if name != "x.y" || args["k"] != "secret" {
						t.Errorf("ran %s %v", name, args)
					}
					a := tt.answers[min(tries, len(tt.answers)-1)]
					tries++
					return a.result, a.err
				},
				log: slog.New(slog.NewTextHandler(&log, nil)), wait: 2 * time.Second, retry: time.Millisecond,
			}
			if tt.tries == 0 {
				h.wait = 20 * time.Millisecond
			}
			h.show("x.y", map[string]string{"k": "secret"})
			if tt.tries != 0 && tries != tt.tries {
				t.Errorf("%d tries, want %d", tries, tt.tries)
			}
			if failed := log.Len() > 0; failed != (tt.tries == 0) || strings.Contains(log.String(), "secret") {
				t.Errorf("log %q", log.String())
			}
		})
	}
}
