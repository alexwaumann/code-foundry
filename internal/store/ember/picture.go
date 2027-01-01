package ember

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif" // DecodeConfig's headers: it reads no more than the size
	_ "image/jpeg"
	_ "image/png"
	"os"
	"regexp"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// Picture is the image a saved result shows on its card in the window: the first screenshot the
// version saved, as the window picks it (gui/frontend/src/ember/lib/emberReview.ts savedImage),
// with its size. The size is read from the file's header once, when the version is saved, so
// that the card can keep the picture's space from its first draw: a board snapshot opens no file.
type Picture struct {
	Version uint32 `json:"version"`
	Path    string `json:"path"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
}

// savedSummary is a version's row in the archive: its summary, and its picture. Picture is nil in
// a row saved before pictures were kept, and zero in one saved without a picture.
type savedSummary struct {
	Version
	Picture *Picture `json:"picture,omitempty"`
}

// taskPicture is what the board knows of a task's latest saved version: which result it is of
// (Version.UpdatedAtMs) and its picture, if any.
type taskPicture struct {
	updatedAtMs int64
	picture     Picture // zero: none
}

// beforeName is a screenshot of how it was, which the card does not show (savedImage).
var beforeName = regexp.MustCompile(`before\.[^.]+$`)

// pictureOf is the picture of a saved comparison: the window's choice of file (conflicts first,
// then the saved order; an image, not deleted, not a "before" shot) when its new side was saved
// whole and its size can be read. Without one it is zero, and the card draws no picture: a late
// one would move what is under it.
func pictureOf(c project.WorktreeCompare, sides func(path string) (project.CompareSides, bool)) Picture {
	if c.Error != "" {
		return Picture{}
	}
	files := slices.Clone(c.Files)
	slices.SortStableFunc(files, func(a, b project.CompareChange) int {
		return cmp.Compare(boolRank(b.Status == "U"), boolRank(a.Status == "U"))
	})
	i := slices.IndexFunc(files, func(f project.CompareChange) bool {
		return reviewImage(f) && f.Status != "D" && !beforeName.MatchString(f.Path)
	})
	if i < 0 {
		return Picture{}
	}
	d, ok := sides(files[i].Path)
	if !ok || d.Error != "" || !d.New.Present || d.New.Truncated || len(d.New.Contents) == 0 {
		return Picture{}
	}
	w, h, ok := imageSize(d.New.Contents)
	if !ok {
		return Picture{}
	}
	return Picture{Path: files[i].Path, Width: w, Height: h}
}

func boolRank(b bool) int {
	if b {
		return 1
	}
	return 0
}

// imageSize reads an image's size from its header: PNG, JPEG and GIF with the standard decoders'
// DecodeConfig, WebP by hand. AVIF and anything else is not read: the card then has no picture.
func imageSize(b []byte) (width, height int, ok bool) {
	if w, h, ok := webpSize(b); ok {
		return w, h, true
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return 0, 0, false
	}
	return cfg.Width, cfg.Height, true
}

// webpSize reads the canvas of a WebP file: its first chunk, VP8X (extended), VP8L (lossless) or
// "VP8 " (lossy), as the format's specification lays them out.
func webpSize(b []byte) (width, height int, ok bool) {
	if len(b) < 30 || string(b[0:4]) != "RIFF" || string(b[8:12]) != "WEBP" {
		return 0, 0, false
	}
	chunk := b[20:]
	switch string(b[12:16]) {
	case "VP8X":
		// Flags (4 bytes), then the canvas's width and height less one, 24 bits each.
		width = 1 + int(uint32(chunk[4])|uint32(chunk[5])<<8|uint32(chunk[6])<<16)
		height = 1 + int(uint32(chunk[7])|uint32(chunk[8])<<8|uint32(chunk[9])<<16)
	case "VP8L":
		// A signature byte, then 14 bits each of width and height less one.
		if chunk[0] != 0x2f {
			return 0, 0, false
		}
		bits := binary.LittleEndian.Uint32(chunk[1:5])
		width, height = 1+int(bits&0x3fff), 1+int(bits>>14&0x3fff)
	case "VP8 ":
		// A frame tag (3 bytes), the start code, then 14 bits each of width and height.
		if chunk[3] != 0x9d || chunk[4] != 0x01 || chunk[5] != 0x2a {
			return 0, 0, false
		}
		width = int(binary.LittleEndian.Uint16(chunk[6:8]) & 0x3fff)
		height = int(binary.LittleEndian.Uint16(chunk[8:10]) & 0x3fff)
	default:
		return 0, 0, false
	}
	return width, height, width > 0 && height > 0
}

// capturePicture is the picture of a capture, from the sides it holds in memory.
func capturePicture(c capture) Picture {
	return pictureOf(c.comparison, func(path string) (project.CompareSides, bool) {
		d, ok := c.sides[path]
		return d, ok
	})
}

// loadPictures reads the picture of each task's latest saved version, for the board. A version
// saved with one has it in its summary; one saved before pictures were kept has its size read
// here from its saved file, once for the store's life. A version whose files expired has none.
// Nothing is written: the archive stays as it was.
func (s *Store) loadPictures(ctx context.Context, tasks []Task) map[string]taskPicture {
	out := map[string]taskPicture{}
	db, err := s.archive(ctx, false)
	if errors.Is(err, os.ErrNotExist) {
		return out
	}
	if err != nil {
		s.log.Warn("ember: could not read the saved results' pictures", "err", err)
		return out
	}
	defer func() { _ = db.Close() }()
	for _, t := range tasks {
		p, err := latestPicture(ctx, db, t.ID)
		if err != nil {
			s.log.Warn("ember: could not read a saved result's picture", "task", t.ID, "err", err)
			continue
		}
		if p != nil {
			out[t.ID] = *p
		}
	}
	return out
}

// latestPicture is task's latest version's picture; nil when it has no version.
func latestPicture(ctx context.Context, db *sql.DB, task string) (*taskPicture, error) {
	var id int64
	var number uint32
	var summary []byte
	var evicted bool
	err := db.QueryRowContext(ctx, `SELECT id,number,summary,comparison IS NULL FROM versions
		WHERE task=? ORDER BY number DESC LIMIT 1`, task).Scan(&id, &number, &summary, &evicted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var saved savedSummary
	if err := json.Unmarshal(summary, &saved); err != nil {
		return nil, fmt.Errorf("summary: %w", err)
	}
	out := &taskPicture{updatedAtMs: saved.UpdatedAtMs}
	switch {
	case evicted:
	case saved.Picture != nil:
		out.picture = *saved.Picture
	default:
		p, err := oldPicture(ctx, db, id)
		if err != nil {
			return nil, err
		}
		out.picture = p
	}
	if out.picture.Path != "" {
		out.picture.Version = number
	} else {
		out.picture = Picture{}
	}
	return out, nil
}

// oldPicture reads the picture of a version saved before pictures were kept: its file list, then
// the one file the card would show.
func oldPicture(ctx context.Context, db *sql.DB, id int64) (Picture, error) {
	var list []byte
	if err := db.QueryRowContext(ctx, "SELECT comparison FROM versions WHERE id=?", id).Scan(&list); err != nil {
		return Picture{}, err
	}
	var c project.WorktreeCompare
	if err := json.Unmarshal(list, &c); err != nil {
		return Picture{}, fmt.Errorf("comparison: %w", err)
	}
	var failed error
	p := pictureOf(c, func(path string) (project.CompareSides, bool) {
		var data []byte
		err := db.QueryRowContext(ctx, "SELECT sides FROM files WHERE owner=? AND path=?", id, path).Scan(&data)
		if err != nil {
			if !errors.Is(err, sql.ErrNoRows) {
				failed = err
			}
			return project.CompareSides{}, false
		}
		var d project.CompareSides
		if err := json.Unmarshal(data, &d); err != nil {
			failed = fmt.Errorf("sides: %w", err)
			return project.CompareSides{}, false
		}
		return d, true
	})
	return p, failed
}
