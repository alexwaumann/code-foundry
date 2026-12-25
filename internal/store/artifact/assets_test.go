package artifact

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"

	"golang.org/x/text/unicode/norm"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// The files beside a page that its versions keep, on real files.

// assets are the paths of the files beside the page that version n keeps, and how many are missing:
// "img/a.png style.css; 2 missing".
func (e *env) assets(id string, n int) string {
	e.t.Helper()
	a, err := e.Get(id)
	if err != nil {
		e.t.Fatal(err)
	}
	v := a.Version(n)
	if v == nil {
		e.t.Fatalf("no version %d", n)
	}
	var p []string
	for _, as := range v.Assets {
		p = append(p, as.Path)
	}
	slices.Sort(p)
	return fmt.Sprintf("%s; %d missing", strings.Join(p, " "), v.AssetsMissing)
}

// keptBeside is what the file at rel beside the page in version n holds, "" for none.
func (e *env) keptBeside(id string, n int, rel string) string {
	e.t.Helper()
	page, err := e.KeptFile(id, n, 0)
	if err != nil {
		e.t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(filepath.Dir(page), filepath.FromSlash(rel)))
	if errors.Is(err, fs.ErrNotExist) {
		return ""
	}
	if err != nil {
		e.t.Fatal(err)
	}
	return string(b)
}

// noneHolds fails if a file in the versions folder holds text.
func (e *env) noneHolds(text string) {
	e.t.Helper()
	_ = filepath.WalkDir(e.versions, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && read(e.t, p) == text {
			e.t.Errorf("%s was kept", p)
		}
		return nil
	})
}

// sitePage is a page in its folder with a stylesheet that imports another and loads a font and an
// image, a module that imports another, and an image.
func sitePage(e *env) string {
	e.file("s-lead/site/style.css", `@import "css/base.css"; body { background: url(img/bg.png) }`)
	e.file("s-lead/site/css/base.css", `@font-face { src: url(../fonts/f.woff2) } h1 { color: red }`)
	e.file("s-lead/site/fonts/f.woff2", "font")
	e.file("s-lead/site/img/bg.png", "bg")
	e.file("s-lead/site/img/logo.png", "logo v1")
	e.file("s-lead/site/js/main.js", `import { util } from "./lib/util.js"; util()`)
	e.file("s-lead/site/js/lib/util.js", `export function util() {}`)
	e.file("s-lead/site/notes.txt", "not loaded")
	return e.file("s-lead/site/index.html", `<!doctype html>
<link rel="stylesheet" href="style.css">
<script type="module" src="js/main.js"></script>
<img src="img/logo.png"> <img src="img/gone.png"> <a href="notes.txt">notes</a>`)
}

func TestVersionKeepsWhatThePageLoads(t *testing.T) {
	e := setup(t)
	page := sitePage(e)
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	if got, want := e.assets(a.ID, 1), "css/base.css fonts/f.woff2 img/bg.png img/logo.png js/lib/util.js js/main.js style.css; 0 missing"; got != want {
		t.Errorf("version 1 keeps %q, want %q", got, want)
	}
	if got := e.keptBeside(a.ID, 1, "img/logo.png"); got != "logo v1" {
		t.Errorf("the logo kept holds %q", got)
	}
	if got := e.keptBeside(a.ID, 1, "notes.txt"); got != "" {
		t.Errorf("a file the page links to, and does not load, was kept: %q", got)
	}

	// A change of only a file beside makes no version.
	writeFile(t, filepath.Join(filepath.Dir(page), "img/logo.png"), "logo v2")
	e.turn("s-lead")
	e.endTurn("s-lead")
	if got := e.history(a.ID); got != "*1:s-lead" {
		t.Errorf("a change of the logo alone made a version: %q", got)
	}
	// A change of the page does, and keeps the logo as it is then; version 1 keeps its own.
	writeFile(t, page, read(t, page)+"<p>more</p>")
	e.turn("s-lead")
	e.endTurn("s-lead")
	if got := e.keptBeside(a.ID, 2, "img/logo.png"); got != "logo v2" {
		t.Errorf("version 2's logo holds %q", got)
	}
	if got := e.keptBeside(a.ID, 1, "img/logo.png"); got != "logo v1" {
		t.Errorf("version 1's logo holds %q after version 2", got)
	}

	// They are in the record after a restart.
	before, _ := e.Get(a.ID)
	e.reopen()
	after, _ := e.Get(a.ID)
	for i := range before.Versions {
		if !slices.Equal(before.Versions[i].Assets, after.Versions[i].Assets) || before.Versions[i].AssetsMissing != after.Versions[i].AssetsMissing {
			t.Errorf("version %d after a restart %+v, before %+v", before.Versions[i].Number, after.Versions[i], before.Versions[i])
		}
	}
}

// What is copied: only what is in the page's folder, readable by a page, no name with a dot,
// no key, no link, nothing that a URL takes out of the folder.
func TestWhatIsNotCopied(t *testing.T) {
	e := setup(t)
	e.Store.o.Files = &fsx.Reader{Roots: fsx.ReadRoots{Home: e.root}, Refused: func(p string) bool { return strings.Contains(p, "/guarded/") }}
	e.file("s-lead/site/guarded/a.css", "guarded")
	e.file("s-lead/site/.env", "dotenv")
	e.file("s-lead/site/.git/config", "gitconfig")
	e.file("s-lead/site/id.pem", "pem")
	e.file("s-lead/up.css", "above")
	e.file("elsewhere/secret.png", "secret")
	e.file("s-lead/site/inside.png", "inside")
	if err := os.Symlink(filepath.Join(e.root, "elsewhere/secret.png"), filepath.Join(e.root, "s-lead/site/out.png")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("inside.png", filepath.Join(e.root, "s-lead/site/alias.png")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(e.root, "elsewhere"), filepath.Join(e.root, "s-lead/site/dir")); err != nil {
		t.Fatal(err)
	}
	e.file("s-lead/site/ok.css", "ok")
	page := e.file("s-lead/site/index.html", `
<link rel="stylesheet" href="guarded/a.css">
<link rel="stylesheet" href=".env">
<link rel="stylesheet" href=".git/config">
<link rel="stylesheet" href="id.pem">
<link rel="stylesheet" href="../up.css">
<link rel="stylesheet" href="%2e%2e/up.css">
<link rel="stylesheet" href="/abs.css">
<link rel="stylesheet" href="`+filepath.Join(e.root, "elsewhere/secret.png")+`">
<link rel="stylesheet" href="file://`+filepath.Join(e.root, "elsewhere/secret.png")+`">
<img src="out.png"><img src="alias.png"><img src="dir/secret.png">
<link rel="stylesheet" href="ok.css">`)
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	// guarded, .env, .git, the key, ../ twice, two absolute paths, the three links: 11. The file:
	// URL loads in no page.
	if got, want := e.assets(a.ID, 1), "ok.css; 11 missing"; got != want {
		t.Errorf("version 1 keeps %q, want %q", got, want)
	}
	for _, s := range []string{"guarded", "dotenv", "gitconfig", "pem", "above", "secret", "inside"} {
		e.noneHolds(s)
	}
}

// A folder swapped for a link between the check and the open leads nowhere.
func TestSwapBetweenCheckAndCopy(t *testing.T) {
	e := setup(t)
	e.file("s-lead/site/img/a.png", "a")
	e.file("elsewhere/a.png", "secret")
	page := e.file("s-lead/site/index.html", `<img src="img/a.png">`)
	img := filepath.Join(e.root, "s-lead/site/img")
	e.Store.checked = func(rel string) {
		if rel == "img/a.png" {
			_ = os.Rename(img, img+"-moved")
			_ = os.Symlink(filepath.Join(e.root, "elsewhere"), img)
		}
	}
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	if got, want := e.assets(a.ID, 1), "; 1 missing"; got != want {
		t.Errorf("version 1 keeps %q, want %q", got, want)
	}
	e.noneHolds("secret")
}

// Past a cap the rest are missing, styles and scripts first; a file that cannot be read is
// missing and the page is kept.
func TestCaps(t *testing.T) {
	defer func(n int, b int64) { assetCap, assetByteCap = n, b }(assetCap, assetByteCap)
	assetCap, assetByteCap = 3, 10
	e := setup(t)
	var html strings.Builder
	for i := range 4 {
		e.file(fmt.Sprintf("s-lead/site/%d.png", i), "img")
		fmt.Fprintf(&html, `<img src="%d.png">`, i)
	}
	e.file("s-lead/site/big.css", "0123456789a")
	e.file("s-lead/site/a.css", "a")
	e.file("s-lead/site/b.js", "b")
	html.WriteString(`<link rel="stylesheet" href="big.css"><link rel="stylesheet" href="a.css"><script src="b.js"></script>`)
	page := e.file("s-lead/site/index.html", html.String())
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	// a.css and b.js before the images; big.css is past 10 bytes; one image fits.
	if got, want := e.assets(a.ID, 1), "0.png a.css b.js; 4 missing"; got != want {
		t.Errorf("version 1 keeps %q, want %q", got, want)
	}

	unreadable := e.file("s-lead/p2/x.css", "x")
	if err := os.Chmod(unreadable, 0); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(e.root, "s-lead/p2/fifo.css"), 0o600); err != nil {
		t.Fatal(err)
	}
	p2 := e.file("s-lead/p2/index.html", `<link rel="stylesheet" href="x.css"><link rel="stylesheet" href="fifo.css">`)
	b := e.attach("s-lead", Attachment{Files: []string{p2}})
	e.save(b.ID)
	if got, want := e.assets(b.ID, 1), "; 2 missing"; got != want {
		t.Errorf("a page beside an unreadable file and a FIFO keeps %q, want %q", got, want)
	}
	if got := e.kept(b.ID, 1, 0); !strings.Contains(got, "x.css") {
		t.Errorf("the page itself was not kept: %q", got)
	}
}

// The parse ends: a cycle of imports, a chain deeper than maxRefDepth, a page past pageParseCap.
func TestParseIsBounded(t *testing.T) {
	e := setup(t)
	e.file("s-lead/site/a.css", `@import "b.css";`)
	e.file("s-lead/site/b.css", `@import "a.css";`)
	for i := range 12 {
		e.file(fmt.Sprintf("s-lead/site/c%d.css", i), fmt.Sprintf(`@import "c%d.css";`, i+1))
	}
	e.file("s-lead/site/c12.css", "end")
	page := e.file("s-lead/site/index.html", `<link rel="stylesheet" href="a.css"><link rel="stylesheet" href="c0.css">`)
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	// c0 is found in the page, and each import is one deeper: c8 is the last kept, and what it
	// imports is missing.
	if got, want := e.assets(a.ID, 1), "a.css b.css c0.css c1.css c2.css c3.css c4.css c5.css c6.css c7.css c8.css; 1 missing"; got != want {
		t.Errorf("version 1 keeps %q, want %q", got, want)
	}

	defer func(n int64) { pageParseCap = n }(pageParseCap)
	pageParseCap = 64
	e.file("s-lead/big/late.css", "late")
	e.file("s-lead/big/early.css", "early")
	big := e.file("s-lead/big/index.html", `<link rel="stylesheet" href="early.css">`+strings.Repeat(" ", 100)+`<link rel="stylesheet" href="late.css">`)
	b := e.attach("s-lead", Attachment{Files: []string{big}})
	e.save(b.ID)
	if got, want := e.assets(b.ID, 1), "early.css; 0 missing"; got != want {
		t.Errorf("a page past the cap keeps %q, want %q", got, want)
	}
}

// A kept file beside that changed, or one that was not kept, makes the version no version to show.
func TestTamperedBeside(t *testing.T) {
	for _, tc := range []struct {
		name   string
		tamper func(t *testing.T, dir string)
	}{
		{"changed", func(t *testing.T, dir string) {
			p := filepath.Join(dir, "style.css")
			_ = os.Chmod(p, 0o600)
			writeFile(t, p, "changed")
		}},
		{"added", func(t *testing.T, dir string) { writeFile(t, filepath.Join(dir, "extra.js"), "x") }},
		{"gone", func(t *testing.T, dir string) { _ = os.Remove(filepath.Join(dir, "style.css")) }},
		{"a link", func(t *testing.T, dir string) {
			_ = os.Remove(filepath.Join(dir, "style.css"))
			_ = os.Symlink("/etc/hosts", filepath.Join(dir, "style.css"))
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := setup(t)
			e.file("s-lead/site/style.css", "body {}")
			page := e.file("s-lead/site/index.html", `<link rel="stylesheet" href="style.css">`)
			a := e.attach("s-lead", Attachment{Files: []string{page}})
			e.save(a.ID)
			p, err := e.KeptFile(a.ID, 1, 0)
			if err != nil {
				t.Fatal(err)
			}
			dir := filepath.Dir(p)
			_ = os.Chmod(dir, 0o700)
			tc.tamper(t, dir)
			if _, err := e.KeptFile(a.ID, 1, 0); !errors.Is(err, ErrTampered) {
				t.Errorf("KeptFile: %v", err)
			}
		})
	}
}

// Going back sets the page's file alone, and says which files beside it differ now.
func TestRestoreLeavesWhatIsBeside(t *testing.T) {
	e := setup(t)
	css := e.file("s-lead/site/style.css", "v1")
	e.file("s-lead/site/same.css", "same")
	e.file("s-lead/site/gone.png", "img")
	page := e.file("s-lead/site/index.html", `<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="same.css"><img src="gone.png"><img src="/abs.png">`)
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	writeFile(t, css, "v2")
	_ = os.Remove(filepath.Join(e.root, "s-lead/site/gone.png"))
	writeFile(t, page, `<link rel="stylesheet" href="style.css">`)
	e.save(a.ID)

	r := e.restore(a.ID, 1)
	if got := read(t, css); got != "v2" {
		t.Errorf("going back wrote the stylesheet: %q", got)
	}
	if !strings.Contains(read(t, page), "same.css") {
		t.Errorf("the page is not version 1's: %q", read(t, page))
	}
	if got, want := strings.Join(r.Beside, " "), "style.css gone.png"; got != want {
		t.Errorf("Beside %q, want %q", got, want)
	}
	if r.BesideMissing != 1 {
		t.Errorf("BesideMissing %d, want 1", r.BesideMissing)
	}
}

// A dropped version takes the files beside it with it, and nothing else.
func TestDroppedVersionTakesWhatIsBeside(t *testing.T) {
	e := setup(t)
	css := e.file("s-lead/site/style.css", "0")
	page := e.file("s-lead/site/index.html", `<link rel="stylesheet" href="style.css">0`)
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	for i := 1; i <= MaxVersions; i++ {
		writeFile(t, css, fmt.Sprint(i))
		writeFile(t, page, fmt.Sprintf(`<link rel="stylesheet" href="style.css">%d`, i))
		e.save(a.ID)
	}
	if got := e.numbers(a.ID); got != "[2 3 4 5 6 7 8 9 10 11] current 11" {
		t.Fatalf("versions %s", got)
	}
	if _, err := os.Stat(e.versionDir(a.ID, 1)); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("version 1's folder: %v", err)
	}
	for n := 2; n <= 11; n++ {
		if got := e.keptBeside(a.ID, n, "style.css"); got != fmt.Sprint(n-1) {
			t.Errorf("version %d's stylesheet holds %q", n, got)
		}
	}
	if got := read(t, css); got != "10" {
		t.Errorf("the stylesheet holds %q", got)
	}

	if _, err := e.Delete(context.Background(), a.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(e.keepDir(a.ID)); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the versions of a deleted artifact: %v", err)
	}
}

// blindTo skips the test unless the disk under dir finds a file by the name other gives for the
// one name makes: what the tests of other spellings are about.
func blindTo(t *testing.T, dir, name, other string) {
	t.Helper()
	writeFile(t, filepath.Join(dir, name), "probe")
	defer func() { _ = os.Remove(filepath.Join(dir, name)) }()
	if _, err := os.Stat(filepath.Join(dir, other)); err != nil {
		t.Skipf("this disk tells %q from %q", name, other)
	}
}

// On a disk that does not tell one spelling of a name from another, a URL that names the page
// or a kept file otherwise loads its copy: nothing is copied over it, and the version opens.
func TestOtherSpellings(t *testing.T) {
	nfc, nfd := norm.NFC.String("é"), norm.NFD.String("é")
	for _, tc := range []struct {
		name  string
		page  string // the page's name
		files map[string]string
		html  string
		want  string
	}{
		{"the page in capitals", "index.html", nil, `<iframe src="INDEX.html"></iframe><img src="Index.HTML">`, "; 0 missing"},
		{"a sheet twice", "index.html", map[string]string{"a.css": "sheet"},
			`<link rel="stylesheet" href="a.css"><link rel="stylesheet" href="A.css"><link rel="stylesheet" href="A.CSS">`, "a.css; 0 missing"},
		{"a sheet in capitals first", "index.html", map[string]string{"a.css": "sheet"},
			`<link rel="stylesheet" href="A.css"><link rel="stylesheet" href="a.css">`, "A.css; 0 missing"},
		{"a folder in capitals", "index.html", map[string]string{"img/a.png": "a", "img/b.png": "b"},
			`<img src="IMG/a.png"><img src="img/b.png">`, "IMG/a.png img/b.png; 0 missing"},
		{"an accent composed, named decomposed", "index.html", map[string]string{nfc + ".css": "sheet"},
			`<link rel="stylesheet" href="` + nfc + `.css"><link rel="stylesheet" href="` + nfd + `.css">`, nfc + ".css; 0 missing"},
		{"an accent decomposed, named composed", "index.html", map[string]string{nfd + ".css": "sheet"},
			`<link rel="stylesheet" href="` + nfd + `.css"><link rel="stylesheet" href="` + nfc + `.css">`, nfd + ".css; 0 missing"},
		{"a page with an accent, named the other way", nfc + ".html", nil, `<iframe src="` + nfd + `.html"></iframe>`, "; 0 missing"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := setup(t)
			site := filepath.Join(e.root, "s-lead/site")
			if err := os.MkdirAll(site, 0o700); err != nil {
				t.Fatal(err)
			}
			blindTo(t, site, "probe-"+nfc+".x", "PROBE-"+nfd+".X")
			for name, text := range tc.files {
				e.file("s-lead/site/"+name, text)
			}
			page := e.file("s-lead/site/"+tc.page, tc.html)
			a := e.attach("s-lead", Attachment{Files: []string{page}})
			e.save(a.ID)
			if got := e.assets(a.ID, 1); got != tc.want {
				t.Errorf("version 1 keeps %q, want %q", got, tc.want)
			}
			kept, err := e.KeptFile(a.ID, 1, 0)
			if err != nil {
				t.Fatalf("the version does not open: %v", err)
			}
			if got := read(t, kept); got != tc.html {
				t.Errorf("the kept page holds %q", got)
			}
			for name, text := range tc.files {
				if got := e.keptBeside(a.ID, 1, name); got != text {
					t.Errorf("%s kept holds %q", name, got)
				}
			}
		})
	}
}

// A file that something is there for already, and that is another file, is missing, and what
// was there is left as it is.
func TestCopyOntoAnotherLeavesIt(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src")
	writeFile(t, src, "new")
	dst := filepath.Join(dir, "dst")
	writeFile(t, dst, "kept")
	f, err := os.Open(src)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	if _, _, made, err := keepCopy(f, dst); err == nil || made {
		t.Errorf("keepCopy onto a file: made %v, %v", made, err)
	}
	if got := read(t, dst); got != "kept" {
		t.Errorf("the file there holds %q", got)
	}
}

// A <base href> moves what the page's URLs name; one out of the folder makes them missing, and
// one on another host names no file beside the page.
func TestBaseOfAPage(t *testing.T) {
	for _, tc := range []struct{ base, want string }{
		{"sub/", "sub/a.css sub/i.png; 0 missing"},
		{"sub/page.html", "sub/a.css sub/i.png; 0 missing"},
		{"../", "; 1 missing"},
		{"/", "; 1 missing"},
		{"https://cdn.example/", "; 0 missing"},
	} {
		t.Run(tc.base, func(t *testing.T) {
			e := setup(t)
			e.file("s-lead/site/a.css", "top")
			e.file("s-lead/site/sub/a.css", `body { background: url(i.png) }`)
			e.file("s-lead/site/sub/i.png", "img")
			page := e.file("s-lead/site/index.html", `<head><base href="`+tc.base+`"><link rel="stylesheet" href="a.css"><img src="https://x.example/y.png">`)
			a := e.attach("s-lead", Attachment{Files: []string{page}})
			e.save(a.ID)
			if got := e.assets(a.ID, 1); got != tc.want {
				t.Errorf("version 1 keeps %q, want %q", got, tc.want)
			}
		})
	}
}

// What counts toward refCap is each file in the folder once: fragments and repeats do not, and
// what is past it is missing.
func TestRefCap(t *testing.T) {
	defer func(n int) { refCap = n }(refCap)
	refCap = 3
	e := setup(t)
	var html bytes.Buffer
	for range 50 {
		html.WriteString(`<svg><use href="#icon"/></svg><img src="0.png"><img src="./0.png">`)
	}
	for i := range 5 {
		e.file(fmt.Sprintf("s-lead/site/%d.png", i), "img")
		fmt.Fprintf(&html, `<img src="%d.png">`, i)
	}
	page := e.file("s-lead/site/index.html", html.String())
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	if got, want := e.assets(a.ID, 1), "0.png 1.png 2.png; 2 missing"; got != want {
		t.Errorf("version 1 keeps %q, want %q", got, want)
	}
}
