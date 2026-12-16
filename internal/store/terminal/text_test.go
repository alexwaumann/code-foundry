package terminal

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

func TestTextWindow(t *testing.T) {
	tests := []struct {
		name                string
		total, cols, screen int
		o                   TextOptions
		start, end          int
	}{
		{"the screen", 100, 80, 24, TextOptions{}, 76, 100},
		{"fewer rows than the screen", 100, 80, 24, TextOptions{Rows: 5}, 95, 100},
		{"more than there is", 100, 80, 24, TextOptions{Rows: 500}, 0, 100},
		{"further back", 100, 80, 24, TextOptions{Rows: 30, Before: 76}, 46, 76},
		{"before the first", 100, 80, 24, TextOptions{Rows: 30, Before: 10}, 0, 10},
		{"a row that is gone", 100, 80, 24, TextOptions{Before: 4000}, 76, 100},
		{"never more than maxTextCells", 50_000, 1024, 24, TextOptions{Rows: 5000}, 50_000 - 512, 50_000},
		{"no columns", 10, 0, 5, TextOptions{}, 5, 10},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if start, end := textWindow(tt.total, tt.cols, tt.screen, tt.o); start != tt.start || end != tt.end {
				t.Errorf("rows [%d, %d), want [%d, %d)", start, end, tt.start, tt.end)
			}
		})
	}
}

// Text gives the screen, then what is above it page by page, and who only reads it is told of
// the output's last change, has no part in the terminal's size and is no subscriber of it.
func TestText(t *testing.T) {
	ctx := testCtx(t)
	b := bus.New()
	m := newTestManager(t, Options{Bus: b})
	changed := bus.Subscribe[TextChanged](b, 1024)
	defer changed.Close()
	script := `i=0; while [ $i -lt 60 ]; do printf '\033[1;32mline %d\033[0m   \n' $i; i=$((i+1)); done; ` +
		`printf '%035d\n' 7; printf done; sleep 30`
	term, err := m.Create(ctx, Spec{Argv: []string{"/bin/sh", "-c", script}, Cols: 30, Rows: 8})
	if err != nil {
		t.Fatal(err)
	}
	read := func(o TextOptions) Text {
		t.Helper()
		got, err := m.Text(ctx, term.ID, o)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	var screen Text
	for !strings.HasSuffix(screen.Text, "\ndone") {
		select {
		case e := <-changed.C():
			if e.ID != term.ID {
				t.Fatalf("TextChanged of %q", e.ID)
			}
			screen = read(TextOptions{})
		case <-ctx.Done():
			t.Fatalf("no TextChanged after the last output; the screen is %q", screen.Text)
		}
	}
	lines := func(from, to int) string {
		var out []string
		for i := from; i < to; i++ {
			out = append(out, fmt.Sprintf("line %d", i))
		}
		return strings.Join(out, "\n")
	}
	long := strings.Repeat("0", 30) + "\n00007\ndone"
	// 60 lines, the long one on two rows, and the last.
	if want := (Text{Text: lines(55, 60) + "\n" + long, Start: 55, End: 63, Total: 63}); screen != want {
		t.Errorf("the screen = %+v\nwant %+v", screen, want)
	}
	if got, want := read(TextOptions{Rows: 10, Before: screen.Start}), (Text{Text: lines(45, 55), Start: 45, End: 55, Total: 63}); got != want {
		t.Errorf("what is above it = %+v\nwant %+v", got, want)
	}
	if got := read(TextOptions{Rows: 3, Unwrap: true}); got.Text != strings.Repeat("0", 34)+"7\ndone" {
		t.Errorf("unwrapped = %q", got.Text)
	}
	if got, _ := m.Get(ctx, term.ID); got.Cols != 30 || got.Rows != 8 {
		t.Errorf("the size is %dx%d after reads", got.Cols, got.Rows)
	}
	if err := m.Resize(ctx, term.ID, 40, 8); err != nil {
		t.Fatal(err)
	}
	select {
	case <-changed.C():
	case <-ctx.Done():
		t.Error("no TextChanged after a resize")
	}
	if _, err := m.Text(ctx, "nope", TextOptions{}); !errors.Is(err, ErrNotFound) {
		t.Errorf("Text of an unknown terminal: %v, want ErrNotFound", err)
	}
	_ = m.Kill(ctx, term.ID)
}

// A terminal that prints all the time announces its text at most once per interval.
func TestTextChangedIsCoalesced(t *testing.T) {
	ctx := testCtx(t)
	b := bus.New()
	m := newTestManager(t, Options{Bus: b, TextInterval: 50 * time.Millisecond})
	changed := bus.Subscribe[TextChanged](b, 4096)
	defer changed.Close()
	start := time.Now()
	term, err := m.Create(ctx, Spec{Argv: []string{"/bin/sh", "-c", `i=0; while [ $i -lt 3000 ]; do echo $i; i=$((i+1)); done`}, Cols: 30, Rows: 8})
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for {
		select {
		case <-changed.C():
			n++
		case <-ctx.Done():
			t.Fatal("the last output was never announced")
		}
		if got, err := m.Text(ctx, term.ID, TextOptions{}); err != nil {
			t.Fatal(err)
		} else if strings.HasSuffix(got.Text, "\n2999") {
			break
		}
	}
	if most := int(time.Since(start)/(50*time.Millisecond)) + 1; n > most {
		t.Errorf("%d TextChanged, want at most %d", n, most)
	}
}
