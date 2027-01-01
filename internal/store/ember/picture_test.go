package ember

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/project"
)

func encoded(t *testing.T, encode func(*bytes.Buffer, image.Image) error, w, h int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := encode(&b, image.NewRGBA(image.Rect(0, 0, w, h))); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func pngOf(t *testing.T, w, h int) []byte {
	return encoded(t, func(b *bytes.Buffer, m image.Image) error { return png.Encode(b, m) }, w, h)
}

// webp is a file of one chunk: RIFF, its size, WEBP, then the chunk's name and size and data.
func webp(name string, data []byte) []byte {
	out := append([]byte("RIFF\x00\x00\x00\x00WEBP"+name), 0, 0, 0, 0)
	binary.LittleEndian.PutUint32(out[16:], uint32(len(data)))
	out = append(out, data...)
	binary.LittleEndian.PutUint32(out[4:], uint32(len(out)-8))
	return append(out, make([]byte, 16)...)
}

func TestImageSize(t *testing.T) {
	t.Parallel()
	// Modernizr's WebP checks: real files of one pixel, lossy, lossless and with alpha (VP8X).
	real := func(s string) []byte {
		b, err := base64.StdEncoding.DecodeString(s)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	vp8x := []byte{0x10, 0, 0, 0, 0x2b, 0x01, 0, 0xc7, 0, 0} // 300 x 200, less one, 24 bits each
	vp8l := []byte{0x2f, 0, 0, 0, 0}
	binary.LittleEndian.PutUint32(vp8l[1:], uint32(640-1)|uint32(480-1)<<14)
	vp8 := []byte{0, 0, 0, 0x9d, 0x01, 0x2a, 0, 0, 0, 0}
	binary.LittleEndian.PutUint16(vp8[6:], 1024)
	binary.LittleEndian.PutUint16(vp8[8:], 768|2<<14) // the top two bits are the scale, not the size
	for _, tt := range []struct {
		name string
		file []byte
		w, h int
	}{
		{"png", pngOf(t, 40, 30), 40, 30},
		{"jpeg", encoded(t, func(b *bytes.Buffer, m image.Image) error { return jpeg.Encode(b, m, nil) }, 17, 9), 17, 9},
		{"gif", encoded(t, func(b *bytes.Buffer, m image.Image) error { return gif.Encode(b, m, nil) }, 5, 8), 5, 8},
		{"webp lossy, real", real("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"), 1, 1},
		{"webp lossless, real", real("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="), 1, 1},
		{"webp alpha, real", real("UklGRkoAAABXRUJQVlA4WAoAAAAQAAAAAAAAAAAAQUxQSAwAAAARBxAR/Q9ERP8DAABWUDggGAAAABQBAJ0BKgEAAQAAAP4AAA3AAP7mtQAAAA=="), 1, 1},
		{"webp extended", webp("VP8X", vp8x), 300, 200},
		{"webp lossless", webp("VP8L", vp8l), 640, 480},
		{"webp lossy", webp("VP8 ", vp8), 1024, 768},
		{"avif: no header we read", append([]byte("\x00\x00\x00\x20ftypavif"), make([]byte, 40)...), 0, 0},
		{"broken", []byte("not a picture at all, only words"), 0, 0},
		{"png cut in its header", pngOf(t, 40, 30)[:20], 0, 0},
		{"webp with a bad start code", webp("VP8 ", make([]byte, 10)), 0, 0},
		{"empty", nil, 0, 0},
	} {
		w, h, ok := imageSize(tt.file)
		if ok != (tt.w > 0) || w != tt.w || h != tt.h {
			t.Errorf("%s: %d x %d %v, want %d x %d", tt.name, w, h, ok, tt.w, tt.h)
		}
	}
}

func TestPictureOf(t *testing.T) {
	t.Parallel()
	shot := pngOf(t, 40, 30)
	whole := func(b []byte) project.CompareSides {
		return project.CompareSides{New: project.FileVersion{Present: true, Binary: true, Contents: b}}
	}
	for _, tt := range []struct {
		name  string
		files []project.CompareChange
		sides map[string]project.CompareSides
		error string
		want  string
	}{
		{name: "the first image", want: "b.png",
			files: []project.CompareChange{{Path: "a.md"}, {Path: "b.png"}, {Path: "c.png"}},
			sides: map[string]project.CompareSides{"b.png": whole(shot), "c.png": whole(shot)}},
		{name: "a conflict first, as the window orders the files", want: "c.png",
			files: []project.CompareChange{{Path: "b.png"}, {Path: "c.png", Status: "U"}},
			sides: map[string]project.CompareSides{"b.png": whole(shot), "c.png": whole(shot)}},
		{name: "not a deleted one, a before shot or a submodule", want: "ok.png",
			files: []project.CompareChange{{Path: "gone.png", Status: "D"}, {Path: "shot-before.png"}, {Path: "sub.png", Submodule: true}, {Path: "ok.png"}},
			sides: map[string]project.CompareSides{"gone.png": whole(shot), "shot-before.png": whole(shot), "sub.png": whole(shot), "ok.png": whole(shot)}},
		{name: "the chosen one cut: none, not the next", files: []project.CompareChange{{Path: "b.png"}, {Path: "c.png"}},
			sides: map[string]project.CompareSides{"b.png": {New: project.FileVersion{Present: true, Truncated: true}}, "c.png": whole(shot)}},
		{name: "the chosen one not saved", files: []project.CompareChange{{Path: "b.png"}}},
		{name: "the chosen one broken", files: []project.CompareChange{{Path: "b.png"}}, sides: map[string]project.CompareSides{"b.png": whole([]byte("nope"))}},
		{name: "an unavailable comparison", error: "unavailable", files: []project.CompareChange{{Path: "b.png"}},
			sides: map[string]project.CompareSides{"b.png": whole(shot)}},
	} {
		got := pictureOf(project.WorktreeCompare{Files: tt.files, Error: tt.error}, func(path string) (project.CompareSides, bool) {
			d, ok := tt.sides[path]
			return d, ok
		})
		want := Picture{}
		if tt.want != "" {
			want = Picture{Path: tt.want, Width: 40, Height: 30}
		}
		if got != want {
			t.Errorf("%s: %+v, want %+v", tt.name, got, want)
		}
	}
}

// The board's task carries its current result's picture, read once when it is saved, and after a
// restart from the archive: also from a result saved before pictures were kept.
func TestBoardPicture(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	e, p, w := reviewEnv(t)
	shot := func(path string, b []byte) {
		p.SetCompare(project.WorktreeCompare{Base: project.ResolvedSource{SHA: "abc"}, TotalFiles: 1, Files: []project.CompareChange{{Path: path, Status: "A", Binary: true}}},
			project.CompareSides{New: project.FileVersion{Present: true, Binary: true, Contents: b}, Status: "A"})
	}
	picture := func(s *Store, id string) *Picture {
		t.Helper()
		task, ok := s.Snapshot().Task(id)
		if !ok {
			t.Fatalf("no task %s", id)
		}
		return task.Picture
	}
	shot("docs/shot.png", pngOf(t, 40, 30))
	task, err := e.s.AddTask(ctx, NewTask{Title: "Shot", ThreadID: w.ID, State: StateDone})
	if err != nil {
		t.Fatal(err)
	}
	want := Picture{Version: 1, Path: "docs/shot.png", Width: 40, Height: 30}
	if got := picture(e.s, task.ID); got == nil || *got != want {
		t.Fatalf("done: %+v, want %+v", got, want)
	}
	if task.Picture == nil || *task.Picture != want {
		t.Fatalf("what the completion returned: %+v", task.Picture)
	}
	// Reopened, the result it showed is no longer the task's.
	doing, done := StateDoing, StateDone
	e.advance(time.Millisecond)
	if _, err := e.s.UpdateTask(ctx, task.ID, TaskUpdate{State: &doing}); err != nil {
		t.Fatal(err)
	}
	if got := picture(e.s, task.ID); got != nil {
		t.Fatalf("doing: %+v", got)
	}
	// A new result whose picture is broken has none: no late picture.
	shot("docs/shot.png", []byte("broken"))
	e.advance(time.Millisecond)
	if _, err := e.s.UpdateTask(ctx, task.ID, TaskUpdate{State: &done}); err != nil {
		t.Fatal(err)
	}
	if got := picture(e.s, task.ID); got != nil {
		t.Fatalf("broken: %+v", got)
	}
	shot("docs/wide.png", pngOf(t, 120, 20))
	e.advance(time.Millisecond)
	if _, err := e.s.UpdateTask(ctx, task.ID, TaskUpdate{State: &doing}); err != nil {
		t.Fatal(err)
	}
	e.advance(time.Millisecond)
	if _, err := e.s.UpdateTask(ctx, task.ID, TaskUpdate{State: &done}); err != nil {
		t.Fatal(err)
	}
	want = Picture{Version: 3, Path: "docs/wide.png", Width: 120, Height: 20}
	if got := picture(e.s, task.ID); got == nil || *got != want {
		t.Fatalf("new result: %+v, want %+v", got, want)
	}

	// After a restart, from the summary.
	e.s.Close()
	again, err := New(ctx, e.opts)
	if err != nil {
		t.Fatal(err)
	}
	if got := picture(again, task.ID); got == nil || *got != want {
		t.Fatalf("restarted: %+v, want %+v", got, want)
	}
	again.Close()

	// A result saved before pictures were kept: its summary has no picture, and its saved file
	// gives the size.
	db, err := e.s.archive(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := db.QueryContext(ctx, "SELECT id,summary FROM versions")
	if err != nil {
		t.Fatal(err)
	}
	old := map[int64][]byte{}
	for rows.Next() {
		var id int64
		var saved savedSummary
		var data []byte
		if err := rows.Scan(&id, &data); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(data, &saved); err != nil || saved.Picture == nil {
			t.Fatalf("a new summary without its picture: %s %v", data, err)
		}
		if old[id], err = json.Marshal(saved.Version); err != nil {
			t.Fatal(err)
		}
	}
	_ = rows.Close()
	for id, data := range old {
		if _, err := db.ExecContext(ctx, "UPDATE versions SET summary=? WHERE id=?", data, id); err != nil {
			t.Fatal(err)
		}
	}
	_ = db.Close()
	reread, err := New(ctx, e.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reread.Close()
	if got := picture(reread, task.ID); got == nil || *got != want {
		t.Fatalf("old record: %+v, want %+v", got, want)
	}
}
