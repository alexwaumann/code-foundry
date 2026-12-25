package command_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// terminal.text --to-file reads the terminal part by part, as the read is read, and writes all
// of it, oldest row first, by file.write's rules for the same caller.
func TestTerminalTextToFile(t *testing.T) {
	// Rows 0 to 9, three at a time from the newest; a reader may be kept out.
	part := func(refuse bool) func(json.RawMessage) (any, error) {
		return func(raw json.RawMessage) (any, error) {
			if refuse {
				return nil, &pageapi.Error{Code: pageapi.Invalid, Err: errors.New("not one that thread s-1 may read by itself")}
			}
			var a pageapi.TerminalTextArgs
			if err := json.Unmarshal(raw, &a); err != nil || a.Terminal != "t-1" {
				return nil, errors.New("bad args " + string(raw))
			}
			end := 10
			if a.Before > 0 {
				end = a.Before
			}
			start := max(0, end-3)
			var rows []string
			for i := start; i < end; i++ {
				rows = append(rows, "row "+string(rune('0'+i)))
			}
			return pageapi.TerminalRows{Text: strings.Join(rows, "\n"), Start: start, End: end, Before: start, Total: 10}, nil
		}
	}
	for _, tt := range []struct {
		name   string
		ctx    command.Context
		to     func(h writeHome) string
		args   map[string]string
		refuse bool
		want   string // in the file, or in the error
	}{
		{"all of it", writeThread, func(h writeHome) string { return filepath.Join(h.checkout, "out.txt") }, nil, false,
			"row 0\nrow 1\nrow 2\nrow 3\nrow 4\nrow 5\nrow 6\nrow 7\nrow 8\nrow 9\n"},
		{"from the command line", writeCLI, func(h writeHome) string { return filepath.Join(h.outside, "out.txt") }, nil, false, "row 0\n"},
		{"over a file", writeThread, func(h writeHome) string { return filepath.Join(h.checkout, "rows.csv") }, nil, false, "is there"},
		{"in the app's own data", writeThread, func(h writeHome) string { return filepath.Join(h.own, "out.txt") }, nil, false, "Code Foundry"},
		{"a terminal it may not read", writeThread, func(h writeHome) string { return filepath.Join(h.checkout, "out.txt") }, nil, true, "may read by itself"},
		{"with rows", writeThread, func(h writeHome) string { return filepath.Join(h.checkout, "out.txt") }, map[string]string{"rows": "3"}, false, "leave out --rows"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			h := newWriteHome(t)
			commandtest.WithData(h.reg).AnswerFunc("terminal.text", part(tt.refuse))
			// The read asks nothing here: what it asks is asks_test.go's.
			h.reg.SetUserQueue(&userQueue{})
			if err := command.RegisterRead(h.reg, "terminal.text"); err != nil {
				t.Fatal(err)
			}
			to := tt.to(h)
			before, _ := os.ReadFile(to)
			args := map[string]string{"terminal": "t-1", "to-file": to}
			for k, v := range tt.args {
				args[k] = v
			}
			res, err := h.reg.Invoke(t.Context(), tt.ctx, "terminal.text", args)
			got, _ := os.ReadFile(to)
			if strings.HasPrefix(tt.want, "row") {
				if err != nil || !strings.HasPrefix(string(got), tt.want) || !strings.HasSuffix(string(got), "row 9\n") {
					t.Fatalf("wrote %q, %v", got, err)
				}
				if j, ok := res.JSON.(pageapi.TerminalRows); !ok || j.Start != 0 || j.End != 10 || j.Text != "" || !strings.Contains(res.Message, to) {
					t.Errorf("%q, %+v", res.Message, res.JSON)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tt.want) || string(got) != string(before) {
				t.Errorf("err = %v, want %q; the file has %q", err, tt.want, got)
			}
		})
	}
}
