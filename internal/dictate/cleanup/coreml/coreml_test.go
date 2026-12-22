package coreml

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/dictate/cleanup"
)

func TestOpenWithoutAModel(t *testing.T) {
	if _, err := Open(t.TempDir()); err == nil {
		t.Error("an empty folder is a model")
	}
}

// openReal opens a copy of the real model, whose folder is in CODE_FOUNDRY_CLEANUP_MODEL.
func openReal(t *testing.T) (*Model, *cleanup.Tagger, string) {
	t.Helper()
	from := os.Getenv("CODE_FOUNDRY_CLEANUP_MODEL")
	if from == "" {
		t.Skip("CODE_FOUNDRY_CLEANUP_MODEL is not set")
	}
	dir := t.TempDir()
	if err := os.CopyFS(dir, os.DirFS(from)); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(filepath.Join(dir, compiledDir)); err != nil {
		t.Fatal(err)
	}
	m, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.Close)
	tagger, err := cleanup.Load(dir, m)
	if err != nil {
		t.Fatal(err)
	}
	return m, tagger, dir
}

func TestRealModel(t *testing.T) {
	_, tagger, dir := openReal(t)
	terms := cleanup.NewTerms([]string{"useState", "CloudSync"})
	for said, want := range map[string]string{
		"We can, uh, ship today.":                                "We can ship today.",
		"Keep useState and --no-verify unchanged.":               "Keep useState and --no-verify unchanged.",
		"Let's meet at 1830.":                                    "Let's meet at 18:30.",
		"Send the report on Tuesday, no wait, Wednesday.":        "Send the report on Wednesday.",
		"The file is src slash main dot rs in the repo.":         "The file is src/main.rs in the repo.",
		"Email priya.raman at northwind.io about it.":            "Email priya.raman@northwind.io about it.",
		"We went to the lake and it was cold, but not too cold.": "We went to the lake and it was cold, but not too cold.",
	} {
		for _, from := range []cleanup.Recognizer{cleanup.Qwen3, cleanup.Apple, cleanup.Parakeet} {
			got, _, err := tagger.Clean(context.Background(), said, from, terms)
			if err != nil {
				t.Fatal(err)
			}
			if from == cleanup.Whisper && got != want {
				t.Errorf("%q became %q, want %q", said, got, want)
			}
			t.Logf("%s: %q -> %q", from, said, got)
		}
	}

	// A damaged compiled model is compiled again.
	compiled := filepath.Join(dir, compiledDir)
	if err := os.RemoveAll(compiled); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(compiled, 0o700); err != nil {
		t.Fatal(err)
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	again.Close()
}

func TestRealModelGivesUpInTime(t *testing.T) {
	m, _, _ := openReal(t)
	release := make(chan struct{})
	m.reqs <- func(tagger) { <-release } // a run that hangs
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := m.Run(ctx, []int32{50281, 50282}); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("error %v", err)
	}
	close(release)
	if _, err := m.Run(context.Background(), []int32{50281, 50282}); err != nil {
		t.Errorf("after the hang: %v", err)
	}
	m.Close()
	if _, err := m.Run(context.Background(), []int32{50281, 50282}); !errors.Is(err, errClosed) {
		t.Errorf("after Close: %v", err)
	}
}
