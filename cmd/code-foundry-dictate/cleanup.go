package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"time"

	"github.com/alexwaumann/code-foundry/internal/dictate/cleanup"
	"github.com/alexwaumann/code-foundry/internal/dictate/cleanup/coreml"
)

// cleanLine is one --clean-up output line.
type cleanLine struct {
	Text    string          `json:"text"`
	Removed cleanup.Removed `json:"removed"`
	US      int64           `json:"us"`
	Error   string          `json:"error,omitempty"`
}

// cleanUp cleans up each line of in, as if it were one phrase, with the model in dir.
func cleanUp(dir string, from cleanup.Recognizer, in io.Reader, out io.Writer, log *slog.Logger) error {
	start := time.Now()
	model, err := coreml.Open(dir)
	if err != nil {
		return err
	}
	defer model.Close()
	tagger, err := cleanup.Load(dir, model)
	if err != nil {
		return err
	}
	log.Info("dictate: clean-up model loaded", "load_ms", time.Since(start).Milliseconds())
	enc := json.NewEncoder(out)
	enc.SetEscapeHTML(false)
	lines := bufio.NewScanner(in)
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		start := time.Now()
		text, removed, err := tagger.Clean(context.Background(), lines.Text(), from, cleanup.Terms{})
		line := cleanLine{Text: text, Removed: removed, US: time.Since(start).Microseconds()}
		if err != nil {
			line.Error = err.Error()
		}
		if err := enc.Encode(line); err != nil {
			return err
		}
	}
	return lines.Err()
}
