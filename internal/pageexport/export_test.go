package pageexport

import (
	"context"
	"encoding/base64"
	"errors"
	"net/url"
	"strings"
	"testing"
)

// origin is a page's origin: what each path serves, and what was asked of it.
type origin struct {
	files map[string]string
	asked []string
}

func (o *origin) fetch(_ context.Context, u *url.URL) ([]byte, string, error) {
	o.asked = append(o.asked, u.Host+u.Path)
	body, ok := o.files[u.Path]
	if !ok {
		return nil, "", errors.New("404 not found")
	}
	ctype := map[string]string{
		".css": "text/css; charset=utf-8", ".js": "text/javascript", ".png": "image/png",
		".woff2": "font/woff2", ".html": "text/html; charset=utf-8",
	}[u.Path[strings.LastIndex(u.Path, "."):]]
	return []byte(body), ctype, nil
}

var paths = Paths{
	Library: func(p string) bool { return p == "/cf/v1/jsx.js" },
	Bridge:  func(p string) bool { return p == "/cf/v1/bridge.js" },
}

func export(t *testing.T, files map[string]string) (string, []string, *origin) {
	t.Helper()
	o := &origin{files: files}
	page, _ := url.Parse("http://g1.localhost:4242/docs/page.html")
	res, err := Export(context.Background(), page, o.fetch, paths)
	if err != nil {
		t.Fatal(err)
	}
	return string(res.HTML), res.Warnings, o
}

func b64(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

func TestExportPutsTheFilesIn(t *testing.T) {
	out, warnings, _ := export(t, map[string]string{
		"/docs/page.html": `<!doctype html><html><head><meta charset="latin1">
<link rel="stylesheet" href="/cf/v1/theme.css"><link rel="stylesheet" href="style.css" media="print">
<link rel="icon" href="icon.png"><link rel="modulepreload" href="m.js">
<script src="/cf/v1/bridge.js"></script><script src="/cf/v1/jsx.js"></script>
<script src="/cf/v1/tailwind.js"></script><script defer src="late.js"></script>
<script type="module" src="mod.js"></script><script type="module" src="lone.js"></script>
<script src="https://cdn.example/x.js"></script></head>
<body style="background:url(bg.png)"><img src="a.png" srcset="a.png 1x, b.png 2x"><img src="gone.png">
<svg><image href="a.png"/></svg><iframe src="other.html"></iframe><p>end</p></body></html>`,
		"/cf/v1/theme.css":   `@import url("/cf/v1/fonts.css") screen; :root{--bg:#111}`,
		"/cf/v1/fonts.css":   `@font-face{src:url(f.woff2)}`,
		"/cf/v1/f.woff2":     "FONT",
		"/docs/style.css":    `p{background:url('../img/p.png#x')}`,
		"/img/p.png":         "P",
		"/docs/icon.png":     "I",
		"/cf/v1/tailwind.js": `var t="</script>";`,
		"/docs/late.js":      "late()",
		"/docs/mod.js":       `import x from "./y.js"`,
		"/docs/lone.js":      `console.log(1)`,
		"/docs/bg.png":       "BG",
		"/docs/a.png":        "A",
		"/docs/b.png":        "B",
	})
	for _, want := range []string{
		`<meta charset="utf-8"/>`,
		`@media screen {` + "\n" + `@font-face{src:url("data:font/woff2;base64,` + b64("FONT") + `")}`,
		`:root{--bg:#111}`,
		`<style media="print">p{background:url("data:image/png;base64,` + b64("P") + `#x")}</style>`,
		`<link rel="icon" href="data:image/png;base64,` + b64("I") + `"/>`,
		`<script src="/cf/v1/jsx.js"></script>`,
		`<script>var t="<\/script>";</script>`,
		`<script type="module" src="mod.js"></script>`,
		`<script type="module">console.log(1)</script>`,
		`<script src="https://cdn.example/x.js"></script>`,
		`style="background:url(&#34;data:image/png;base64,` + b64("BG") + `&#34;)"`,
		`srcset="data:image/png;base64,` + b64("A") + ` 1x, data:image/png;base64,` + b64("B") + ` 2x"`,
		`<img src="gone.png"/>`,
		`<image href="data:image/png;base64,` + b64("A") + `"></image>`,
		`<p>end</p><script>late()</script></body>`,
	} {
		if !strings.Contains(out, want) {
			t.Errorf("export has no %s\n%s", want, out)
		}
	}
	for _, gone := range []string{"bridge.js", "modulepreload", "latin1"} {
		if strings.Contains(out, gone) {
			t.Errorf("export still has %s", gone)
		}
	}
	joined := strings.Join(warnings, "\n")
	for _, want := range []string{"bridge (/cf/v1/bridge.js)", "React modules (/cf/v1/jsx.js)", "/docs/mod.js imports", "/docs/gone.png is left out", "frame (/docs/other.html)"} {
		if !strings.Contains(joined, want) {
			t.Errorf("no warning about %s in\n%s", want, joined)
		}
	}
}

// What is not on the page's origin is not read: a link elsewhere stays a link.
func TestExportReadsOnlyItsOrigin(t *testing.T) {
	_, _, o := export(t, map[string]string{
		"/docs/page.html": `<img src="http://other.localhost:4242/secret.png"><img src="//g2.localhost:4242/a.png">` +
			`<style>a{background:url(http://127.0.0.1:4242/preview/x/y.png)}</style><img src="data:image/png;base64,AA==">`,
	})
	for _, a := range o.asked {
		if !strings.HasPrefix(a, "g1.localhost:4242/") {
			t.Errorf("asked another origin for %s", a)
		}
	}
}

func TestExportTooLarge(t *testing.T) {
	big := strings.Repeat("x", MaxBytes/2+1)
	o := &origin{files: map[string]string{"/docs/page.html": `<img src="a.png"><img src="b.png">`, "/docs/a.png": big, "/docs/b.png": big}}
	page, _ := url.Parse("http://g1.localhost:4242/docs/page.html")
	if _, err := Export(context.Background(), page, o.fetch, paths); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("err = %v, want ErrTooLarge", err)
	}
}

func TestExportFollowsBase(t *testing.T) {
	out, _, _ := export(t, map[string]string{
		"/docs/page.html": `<head><base href="/assets/"></head><img src="a.png">`,
		"/assets/a.png":   "A",
	})
	if !strings.Contains(out, b64("A")) {
		t.Errorf("the image under <base> is not in it:\n%s", out)
	}
}
