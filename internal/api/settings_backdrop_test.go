package api

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/backdrop"
	"github.com/alexwaumann/code-foundry/internal/store/backdrop/backdroptest"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
)

// The real store behind Settings: import selects, list shows, read returns the
// bytes, remove of the selected one falls back to forest.
func TestSettingsBackdrops(t *testing.T) {
	set, path := newSettingsFake(t, nil)
	dir := filepath.Dir(path)
	h := NewSettings(set).WithBackdrops(backdrop.New(backdrop.Options{Dir: filepath.Join(dir, "backdrops"), Settings: set}))
	ctx := context.Background()

	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewGray(image.Rect(0, 0, 32, 18))); err != nil {
		t.Fatal(err)
	}
	src := filepath.Join(dir, "my picture.png")
	if err := os.WriteFile(src, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	b, err := h.ImportBackdrop(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Name) != 36 || b.Width != 32 || b.Height != 18 || b.Size != buf.Len() || time.Since(b.AddedAt) > time.Minute {
		t.Fatalf("imported = %v", b)
	}
	vals := set.Snapshot().Values
	if vals[settings.KeyBackdrop] != "custom" || vals[settings.KeyBackdropFile] != b.Name {
		t.Fatalf("selection = %q %q", vals[settings.KeyBackdrop], vals[settings.KeyBackdropFile])
	}

	list, err := h.Backdrops(ctx)
	if err != nil || len(list) != 1 || list[0] != b {
		t.Fatalf("list = %v, %v", list, err)
	}
	data, mimeType, err := h.ReadBackdrop(ctx, b.Name)
	if err != nil || mimeType != "image/png" || !bytes.Equal(data, buf.Bytes()) {
		t.Fatalf("read = %q %d bytes, %v", mimeType, len(data), err)
	}
	if err := h.RemoveBackdrop(ctx, b.Name); err != nil {
		t.Fatal(err)
	}
	vals = set.Snapshot().Values
	if vals[settings.KeyBackdrop] != "forest" || vals[settings.KeyBackdropFile] != "" {
		t.Fatalf("after remove: %q %q", vals[settings.KeyBackdrop], vals[settings.KeyBackdropFile])
	}
	if list, _ := h.Backdrops(ctx); len(list) != 0 {
		t.Fatalf("list after remove = %v", list)
	}
}

func TestSettingsBackdropErrors(t *testing.T) {
	set, _ := newSettingsFake(t, nil)
	fake := backdroptest.New()
	fake.Fail("/x/notes.txt", fmt.Errorf("%w: image type %q", backdrop.ErrInvalidArgument, "text/plain"))
	fake.Fail("/x/gone.png", fmt.Errorf("%w: image %q does not exist", backdrop.ErrNotFound, "/x/gone.png"))
	fake.Fail("boom.png", errors.New("disk on fire"))
	h := NewSettings(set).WithBackdrops(fake)
	bare := NewSettings(set)
	ctx := context.Background()

	tests := []struct {
		name string
		call func(*Settings) error
		code connect.Code
	}{
		{"unsupported import", func(h *Settings) error {
			_, err := h.ImportBackdrop(ctx, "/x/notes.txt")
			return err
		}, connect.CodeInvalidArgument},
		{"missing import", func(h *Settings) error {
			_, err := h.ImportBackdrop(ctx, "/x/gone.png")
			return err
		}, connect.CodeNotFound},
		{"remove unknown", func(h *Settings) error {
			return h.RemoveBackdrop(ctx, "nope.png")
		}, connect.CodeNotFound},
		{"read unknown", func(h *Settings) error {
			_, _, err := h.ReadBackdrop(ctx, "nope.png")
			return err
		}, connect.CodeNotFound},
		{"other failure", func(h *Settings) error {
			_, _, err := h.ReadBackdrop(ctx, "boom.png")
			return err
		}, connect.CodeInternal},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := connect.CodeOf(tt.call(h)); got != tt.code {
				t.Fatalf("code = %v, want %v", got, tt.code)
			}
			if got := connect.CodeOf(tt.call(bare)); got != connect.CodeUnimplemented {
				t.Fatalf("without a store: %v, want unimplemented", got)
			}
		})
	}
}
