package coreml

import (
	"context"
	"fmt"
	"time"

	"github.com/alexwaumann/code-foundry/internal/dictate/cleanup"
)

// Cleaner is the clean-up model for the engine (dictate.Cleaner): Whisper's words cleaned up,
// or not at all. Its zero value has no model loaded.
type Cleaner struct {
	model  *Model
	tagger *cleanup.Tagger
}

// warmUp is a sentence with a bit of everything, run once so that the first phrase does not
// wait for Core ML to get ready.
const warmUp = "Um, so I was going to send the notes at two thirty, actually let's meet tomorrow."

// Load loads the model of a folder in place of the one loaded.
func (c *Cleaner) Load(dir string) error {
	c.Unload()
	model, err := Open(dir)
	if err != nil {
		return err
	}
	tagger, err := cleanup.Load(dir, model)
	if err != nil {
		model.Close()
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, _, err := tagger.Clean(ctx, warmUp, cleanup.Whisper, cleanup.Terms{}); err != nil {
		model.Close()
		return fmt.Errorf("try the clean-up model: %w", err)
	}
	c.model, c.tagger = model, tagger
	return nil
}

// Unload frees the model.
func (c *Cleaner) Unload() {
	if c.model != nil {
		c.model.Close()
	}
	c.model, c.tagger = nil, nil
}

// CleanUp is text cleaned up, with the words of terms kept.
func (c *Cleaner) CleanUp(ctx context.Context, text string, terms []string) (string, error) {
	if c.tagger == nil {
		return "", errClosed
	}
	out, _, err := c.tagger.Clean(ctx, text, cleanup.Whisper, cleanup.NewTerms(terms))
	return out, err
}
