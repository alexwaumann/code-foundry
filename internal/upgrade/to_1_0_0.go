package upgrade

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"github.com/BurntSushi/toml"
)

// to100 are the steps for a home from before 1.0.0.
var to100 = []Step{
	{
		To: "1.0.0", Name: "default-model",
		Does: "Threads start on Opus 5.5 where the settings still name an older default",
		Run:  defaultModel,
	},
}

// defaultModel takes the default model of new threads out of a settings file that still has an
// old default: Sonnet 5.5, or a retired Sonnet, each the default in its time. Such a file
// follows the app's default from then on. Any other model was picked and stays, also Haiku 4.5,
// which 1.0.0 reads as Sonnet 5.5.
//
// Tip builds before 1.0.0 did this in the settings store and recorded it beside the file. Where
// they have, a Sonnet in the file was picked since.
func defaultModel(ctx context.Context, h *Home) error {
	path := filepath.Join(h.Paths.Home(), "settings.toml")
	cleared, err := os.ReadFile(path + ".cleared")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if slices.Contains(strings.Fields(string(cleared)), "threads.default_model-opus-5-5-2026-12") {
		return nil
	}
	text, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	// without is what the file sets besides the default model, and model what it sets that to.
	without := func(text []byte) (doc map[string]any, model any, err error) {
		if err := toml.Unmarshal(text, &doc); err != nil {
			return nil, nil, err
		}
		if threads, ok := doc["threads"].(map[string]any); ok {
			model = threads["default_model"]
			delete(threads, "default_model")
			if len(threads) == 0 {
				delete(doc, "threads")
			}
		}
		return doc, model, nil
	}
	rest, model, err := without(text)
	if err != nil {
		return err
	}
	if !slices.Contains([]any{"claude-sonnet-5-5[1m]", "claude-sonnet-5[1m]", "claude-sonnet-4-6[1m]"}, model) {
		return nil
	}
	// The user may have written the file, with comments: only the line goes, which is the one
	// without which the file sets all the same but the model.
	lines := bytes.SplitAfter(text, []byte("\n"))
	for i, line := range lines {
		if !bytes.Contains(line, []byte("default_model")) {
			continue
		}
		next := bytes.Join(slices.Delete(slices.Clone(lines), i, i+1), nil)
		if left, model, err := without(next); err != nil || model != nil || !reflect.DeepEqual(left, rest) {
			continue
		}
		if err := h.Backup(ctx, path); err != nil {
			return err
		}
		return h.Replace(path, next)
	}
	h.Log.Warn("upgrade: the default model shares its line with other settings, so it stays; take it out by hand to follow the app's default", "path", path, "model", model)
	return nil
}
