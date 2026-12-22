package dictation_test

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/dictation/dictationtest"
)

type entry struct {
	name, body string
	mode       fs.FileMode
}

func zipOf(t *testing.T, entries ...entry) []byte {
	t.Helper()
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	for _, e := range entries {
		h := &zip.FileHeader{Name: e.name, Method: zip.Deflate}
		h.SetMode(e.mode | 0o644)
		f, err := w.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.Write([]byte(e.body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func goodZip(t *testing.T) []byte {
	return zipOf(t, entry{"root/", "", fs.ModeDir}, entry{"root/runtime.json", "{}", 0}, entry{"root/m.mlpackage/Data/w.bin", "weights", 0})
}

var mirror, origin = dictation.ReleaseAsset{Repo: "o/mirror", Tag: "t", Asset: "tagger.zip"}, dictation.ReleaseAsset{Repo: "o/origin", Tag: "t", Asset: "tagger.zip"}

// archiveOf is a clean-up model whose zip is body, on two GitHub releases.
func archiveOf(body []byte) dictation.Archive {
	sum := sha256.Sum256(body)
	return dictation.Archive{Root: "root", Model: dictation.Model{
		Name: "tagger.zip", Sources: []dictation.Source{{GitHub: &mirror}, {GitHub: &origin}},
		Size: int64(len(body)), SHA256: hex.EncodeToString(sum[:]),
	}}
}

// withCleanUp is a store with Whisper on disk, clean-up on, and body to download.
func withCleanUp(t *testing.T, body []byte, gh *dictationtest.Gh, engine func(*dictationtest.Engine)) *harness {
	l := &dictationtest.Launcher{}
	l.SetSetup(engine)
	return newHarness(t, setup{enabled: true, model: true, launcher: l, opts: func(o *dictation.Options) {
		o.CleanUpModel, o.Gh = archiveOf(body), gh
		o.Prefs = func() dictation.Prefs { return dictation.Prefs{Spoken: dictate.Spoken{CleanUp: true}} }
	}})
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(3 * time.Second); !ok(); time.Sleep(2 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("waiting for %s", what)
		}
	}
}

// files are the files under dir. The store may be at work there, so one that goes away
// meanwhile is not one.
func files(t *testing.T, dir string) []string {
	t.Helper()
	var out []string
	if err := fs.WalkDir(os.DirFS(dir), ".", func(p string, d fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err == nil && !d.IsDir() {
			out = append(out, p)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

// told waits until the last engine was told that the model is in the store's folder.
func (h *harness) told() {
	h.t.Helper()
	eventually(h.t, "the engine to be told", func() bool {
		return h.launcher.Last() != nil && h.launcher.Last().CleanUpDir() == filepath.Join(h.dir, "tagger")
	})
}

func TestCleanUpModelComesByItself(t *testing.T) {
	for _, tc := range []struct {
		name string
		from dictation.ReleaseAsset
	}{{"the first source", mirror}, {"the second", origin}} {
		t.Run(tc.name, func(t *testing.T) {
			body := goodZip(t)
			h := withCleanUp(t, body, &dictationtest.Gh{Asset: tc.from, Body: body}, nil)
			h.told()
			want := []string{"tagger/m.mlpackage/Data/w.bin", "tagger/runtime.json", "test.bin"}
			if got := files(t, h.dir); !slices.Equal(got, want) {
				t.Errorf("files %q, want %q", got, want)
			}
			if s := h.store.Snapshot(); s.State != dictation.Ready || s.Error != "" {
				t.Errorf("snapshot %+v", s)
			}
			if _, err := h.store.RemoveModel(); err != nil {
				t.Fatal(err)
			}
			if left := files(t, h.dir); len(left) != 0 {
				t.Errorf("left %q", left)
			}
		})
	}
}

// Dictation is not held up by the download, removing the model stops it, and with clean-up
// off there is none.
func TestCleanUpDownloadInTheBackground(t *testing.T) {
	body := goodZip(t)
	gh := &dictationtest.Gh{Asset: mirror, Body: body, Hold: make(chan struct{})}
	h := withCleanUp(t, body, gh, nil)
	h.waitState(dictation.Ready)
	eventually(t, "the download", func() bool { return len(gh.Calls()) == 2 })
	id, err := h.store.Start(context.Background(), "c1", dictation.Place{})
	if err != nil {
		t.Fatal(err)
	}
	h.launcher.Last().Speak("On Tuesday, um, no, Thursday.")
	if err := h.store.Stop(context.Background(), id, true); err != nil {
		t.Fatal(err)
	}
	if got, want := phrasesAndEnd(h.sessionEvents(id)), []string{"On Tuesday, no, Thursday.", "ended:stopped"}; !slices.Equal(got, want) {
		t.Errorf("events %q, want %q", got, want)
	}
	if _, err := h.store.RemoveModel(); err != nil {
		t.Fatal(err)
	}
	if left := files(t, h.dir); len(left) != 0 {
		t.Errorf("left %q", left)
	}

	gh = &dictationtest.Gh{Asset: mirror, Body: body}
	h = newHarness(t, setup{enabled: true, model: true, opts: func(o *dictation.Options) { o.CleanUpModel, o.Gh = archiveOf(body), gh }})
	h.waitState(dictation.Ready)
	time.Sleep(20 * time.Millisecond)
	if n := len(gh.Calls()); n != 0 {
		t.Errorf("%d runs of gh with clean-up off", n)
	}
}

// A failed download says nothing to the user and is tried again later.
func TestCleanUpDownloadRetries(t *testing.T) {
	body := goodZip(t)
	gh := &dictationtest.Gh{Asset: dictation.ReleaseAsset{Repo: "o/none"}, Body: body}
	h := withCleanUp(t, body, gh, nil)
	eventually(t, "both sources", func() bool { return len(gh.Calls()) == 2 })
	h.waitState(dictation.Ready)
	for _, wait := range []time.Duration{time.Minute, 10 * time.Minute, time.Hour, time.Hour} {
		n := len(gh.Calls())
		eventually(t, "the next try", func() bool { // the timer is set a moment after the last run
			h.clock.Advance(wait)
			time.Sleep(2 * time.Millisecond)
			return len(gh.Calls()) >= n+2
		})
	}
	if s := h.store.Snapshot(); s.State != dictation.Ready || s.Error != "" {
		t.Errorf("snapshot %+v", s)
	}
}

func TestCleanUpArchiveIsChecked(t *testing.T) {
	many := []entry{}
	for i := range 101 {
		many = append(many, entry{"root/" + strings.Repeat("a", i+1), "", 0})
	}
	for name, body := range map[string][]byte{
		"not a zip":       []byte("no zip at all"),
		"empty":           zipOf(t),
		"another root":    zipOf(t, entry{"other/runtime.json", "{}", 0}),
		"up and out":      zipOf(t, entry{"root/../../evil", "x", 0}),
		"absolute":        zipOf(t, entry{"/etc/evil", "x", 0}),
		"a backslash":     zipOf(t, entry{`root/..\evil`, "x", 0}),
		"a link":          zipOf(t, entry{"root/link", "/etc/passwd", fs.ModeSymlink}),
		"twice the same":  zipOf(t, entry{"root/a", "x", 0}, entry{"root/a", "y", 0}),
		"too many":        zipOf(t, many...),
		"no name":         zipOf(t, entry{"root/", "", fs.ModeDir}, entry{"root//a", "x", 0}),
		"a folder's file": zipOf(t, entry{"root/a", "x", 0}, entry{"root/a/b", "y", 0}),
	} {
		t.Run(name, func(t *testing.T) {
			gh := &dictationtest.Gh{Asset: mirror, Body: body}
			h := withCleanUp(t, body, gh, nil)
			eventually(t, "the download to be refused", func() bool {
				got := files(t, h.dir)
				return len(gh.Calls()) == 2 && slices.Equal(got, []string{"test.bin"})
			})
			if dir := h.launcher.Last().CleanUpDir(); dir != "" {
				t.Errorf("the engine was told of %q", dir)
			}
			if _, err := os.Stat(filepath.Join(filepath.Dir(h.dir), "evil")); err == nil {
				t.Error("a file landed outside the folder")
			}
		})
	}
}

// The clean-up model answers outside the store's lock, its phrases land before the session's
// end, and one that never answers costs its clean-up and no words.
func TestSessionPhrasesCleanedUp(t *testing.T) {
	body := goodZip(t)
	asked, answer := make(chan string, 1), make(chan struct{})
	h := withCleanUp(t, body, &dictationtest.Gh{Asset: mirror, Body: body}, func(e *dictationtest.Engine) {
		e.SetCleanUp(func(ctx context.Context, text string) (string, error) {
			if strings.HasPrefix(text, "Late") {
				<-ctx.Done()
				return "", ctx.Err()
			}
			asked <- text
			<-answer
			return "On Thursday.", nil
		})
	})
	h.told()
	h.waitState(dictation.Ready)
	id, err := h.store.Start(context.Background(), "c1", dictation.Place{})
	if err != nil {
		t.Fatal(err)
	}
	h.launcher.Last().Speak("On Tuesday, um, no, Thursday.")
	if got := <-asked; got != "On Tuesday, no, Thursday." {
		t.Errorf("the model was asked for %q", got)
	}
	h.store.ComposerTarget(true, false) // takes the lock
	close(answer)
	want := []string{"On Thursday."}
	// Together they take longer than FlushWait.
	n := int(dictation.FlushWait/dictate.CleanUpWait) + 2
	for range n {
		h.launcher.Last().Speak("Late, um, words.")
		want = append(want, "Late, words.")
	}
	if err := h.store.Stop(context.Background(), id, true); err != nil {
		t.Fatal(err)
	}
	want = append(want, "ended:stopped")
	if got := phrasesAndEnd(h.sessionEvents(id)); !slices.Equal(got, want) {
		t.Errorf("events %q, want %q", got, want)
	}
}

// A restarted engine is told again.
func TestCleanUpModelAfterACrash(t *testing.T) {
	body := goodZip(t)
	h := withCleanUp(t, body, &dictationtest.Gh{Asset: mirror, Body: body}, nil)
	h.told()
	h.launcher.Last().Crash(nil)
	eventually(t, "a second engine", func() bool { h.clock.Advance(time.Second); return h.launcher.Count() == 2 })
	h.told()
}
