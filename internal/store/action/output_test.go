package action

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

func TestOutputWindow(t *testing.T) {
	const all = "one\ntwo\nthree\n" // 14 bytes
	tests := []struct {
		name  string
		kept  string
		total int64
		o     OutputOptions
		want  Output
	}{
		{"all of it", all, 14, OutputOptions{}, Output{Text: all, End: 14}},
		{"a limit that all fits in", all, 14, OutputOptions{Limit: 14}, Output{Text: all, End: 14}},
		{"whole lines only", all, 14, OutputOptions{Limit: 8}, Output{Text: "three\n", Start: 8, End: 14}},
		{"a cut between lines", all, 14, OutputOptions{Limit: 6}, Output{Text: "three\n", Start: 8, End: 14}},
		{"further back", all, 14, OutputOptions{Limit: 4, Before: 8}, Output{Text: "two\n", Start: 4, End: 8}},
		{"a line longer than the limit", all, 14, OutputOptions{Limit: 3}, Output{Text: "ee\n", Start: 11, End: 14}},
		{"never half a character", "a\u00e9\u00e9", 5, OutputOptions{Limit: 3}, Output{Text: "\u00e9", Start: 3, End: 5}},
		{"earlier output is gone", "wo\nthree\n", 14, OutputOptions{}, Output{Text: "three\n", Start: 8, End: 14, First: 5}},
		{"the rest of a line that is gone", "wo\nthree\n", 14, OutputOptions{Before: 8}, Output{Text: "wo\n", Start: 5, End: 8, First: 5}},
		{"before what is kept", "wo\nthree\n", 14, OutputOptions{Before: 2}, Output{Start: 5, End: 5, First: 5}},
		{"after the end", all, 14, OutputOptions{Before: 99, Limit: 6}, Output{Text: "three\n", Start: 8, End: 14}},
		{"no text", "a\xffb", 3, OutputOptions{}, Output{Text: "a\uFFFDb", End: 3}},
		{"nothing printed", "", 0, OutputOptions{Limit: 5}, Output{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := outputWindow([]byte(tt.kept), tt.total, tt.o); got != tt.want {
				t.Errorf("got %+v\nwant %+v", got, tt.want)
			}
		})
	}
}

// A background run says when it printed, the last of it included, and a burst says so once.
func TestRunOutput(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	printed := bus.Subscribe[RunOutput](h.bus, 4096)
	defer printed.Close()
	h.create(CreateOptions{ProjectID: "web", Name: "Loud", Command: "i=0; while [ $i -lt 2000 ]; do echo $i; i=$((i+1)); done"})
	h.create(CreateOptions{ProjectID: "web", Name: "Serve", Command: "true", InTerminal: true})
	start := time.Now()
	r, err := h.m.Run(ctx, RunOptions{Action: "Loud", Worktree: h.web})
	if err != nil {
		t.Fatal(err)
	}
	n, timeout := 0, time.After(20*time.Second)
	for {
		select {
		case e := <-printed.C():
			if n++; e.RunID != r.ID {
				t.Fatalf("RunOutput of %q", e.RunID)
			}
		case <-timeout:
			t.Fatal("the last output was never announced")
		}
		got, err := h.m.Output(ctx, r.ID, OutputOptions{Limit: 10})
		if err != nil {
			t.Fatal(err)
		}
		if got.Text == "1998\n1999\n" {
			break
		}
	}
	if most := int(time.Since(start)/outputInterval) + 1; n > most {
		t.Errorf("%d RunOutput, want at most %d", n, most)
	}

	serve, err := h.m.Run(ctx, RunOptions{Action: "Serve", Worktree: h.web})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.m.Output(ctx, serve.ID, OutputOptions{}); !errors.Is(err, ErrFailedPrecondition) {
		t.Errorf("the output of a terminal's run: %v, want ErrFailedPrecondition", err)
	}
	if _, err := h.m.Output(ctx, "nope", OutputOptions{}); !errors.Is(err, ErrNotFound) {
		t.Errorf("the output of an unknown run: %v, want ErrNotFound", err)
	}
}

// Who hears that a run started finds it among the records.
func TestRunIsRecordedBeforeItIsPublished(t *testing.T) {
	h := newHarness(t)
	h.create(CreateOptions{ProjectID: "web", Name: "Build", Command: "true"})
	recorded := make(chan bool, 8)
	sub := bus.Subscribe[Event](h.bus, 64)
	defer sub.Close()
	go func() {
		for e := range sub.C() {
			if u, ok := e.(RunUpdated); ok {
				recs, err := h.m.RunRecords(context.Background(), "web")
				recorded <- err == nil && len(recs) == 1 && recs[0].RunID == u.Run.ID
			}
		}
	}()
	if _, err := h.m.Run(context.Background(), RunOptions{Action: "Build", Worktree: h.web}); err != nil {
		t.Fatal(err)
	}
	if !<-recorded {
		t.Error("the run was published before it was recorded")
	}
}
