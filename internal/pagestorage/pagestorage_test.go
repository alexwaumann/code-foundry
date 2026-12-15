package pagestorage_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

func TestSetLatestMakesRoom(t *testing.T) {
	dir, log := t.TempDir(), slog.New(slog.DiscardHandler)
	mayGo := func(key string, _ json.RawMessage) bool { return key != "keep" }
	set := func(key, value string) error {
		return pagestorage.SetLatest(dir, key, &value, mayGo, "test", log)
	}
	must := func(key, value string) {
		t.Helper()
		if err := set(key, value); err != nil {
			t.Fatalf("%s: %v", key, err)
		}
	}
	keys := func() []string {
		t.Helper()
		all, err := pagestorage.Read(dir, log)
		if err != nil {
			t.Fatal(err)
		}
		b, err := os.ReadFile(filepath.Join(dir, pagestorage.File))
		if err != nil || len(b) > pagestorage.Max {
			t.Fatalf("%d bytes, %v", len(b), err)
		}
		return slices.Sorted(maps.Keys(all))
	}
	value := func(kib int) string { return `"` + strings.Repeat("x", kib<<10) + `"` }

	// A file as Set writes it, sorted by key: z is the last one, whenever it was set.
	old := value(1)
	for _, k := range []string{"z", "a"} {
		if _, err := pagestorage.Set(dir, k, &old, "test", log); err != nil {
			t.Fatal(err)
		}
	}
	must("keep", value(100))
	for i := range 5 {
		must(fmt.Sprint(i), value(20))
	}
	must("0", value(20)) // set again, so the latest
	must("a", value(1))
	if got := keys(); !slices.Equal(got, []string{"0", "1", "2", "3", "4", "a", "keep", "z"}) {
		t.Fatalf("dropped without need: %v", got)
	}
	must("new", value(60))
	if got := keys(); !slices.Equal(got, []string{"0", "2", "3", "4", "a", "keep", "new"}) {
		t.Fatalf("kept %v, want all but the two set longest ago, z and 1", got)
	}
	// No room even without all that may go: nothing is written.
	if err := set("huge", value(200)); !errors.Is(err, pagestorage.ErrInvalid) {
		t.Fatalf("over the limit: %v", err)
	}
	if got := keys(); len(got) != 7 {
		t.Fatalf("a refused write left %v", got)
	}
	if err := pagestorage.SetLatest(dir, "new", nil, mayGo, "test", log); err != nil || slices.Contains(keys(), "new") {
		t.Fatalf("removing: %v", err)
	}
	// What cannot be read is replaced, as Set does.
	for _, text := range []string{`null`, `{"a":1`, `[1]`, `{"a":1,"a":2}`} {
		if err := os.WriteFile(filepath.Join(dir, pagestorage.File), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		must("b", "3")
		if all, err := pagestorage.Read(dir, log); err != nil || string(all["b"]) != "3" || len(all) > 2 {
			t.Fatalf("after %s: %v, %v", text, all, err)
		}
	}
}
