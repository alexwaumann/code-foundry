package artifact

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

// refsText is refs in a few words: "style.css:code/css img.png:media".
func refsText(refs []rawRef) string {
	classes := []string{"code", "font", "media"}
	syntaxes := []string{"", "/css", "/module"}
	out := make([]string, len(refs))
	for i, r := range refs {
		out[i] = fmt.Sprintf("%s:%s%s", r.url, classes[r.class], syntaxes[r.syntax])
	}
	return strings.Join(out, " ")
}

func TestRefsOfHTML(t *testing.T) {
	for _, tc := range []struct{ name, html, want string }{
		{"stylesheet and script", `<link rel="stylesheet" href="style.css"><script src="app.js"></script>`,
			"style.css:code/css app.js:code"},
		{"module", `<script type="module" src="main.js"></script>`, "main.js:code/module"},
		{"inline module", `<script type="module">import { a } from "./lib/a.js"; import("./lazy.js")</script>`,
			"./lib/a.js:code/module ./lazy.js:code/module"},
		{"a classic inline script imports nothing", `<script>import x from "./x.js"</script>`, ""},
		{"inline style", `<style>@import "base.css"; body { background: url(img/bg.png) } @font-face { src: url('f.woff2') }</style>`,
			"base.css:code/css img/bg.png:media f.woff2:font"},
		{"style attribute", `<div style="background-image: url(&quot;a.png&quot;)"></div>`, "a.png:media"},
		{"images", `<img src="a.png" srcset="a-2x.png 2x, a-3x.png 3x"><picture><source srcset="b.webp"></picture>`,
			"a.png:media a-2x.png:media a-3x.png:media b.webp:media"},
		{"media", `<video src="v.mp4" poster="p.jpg"><track src="t.vtt"></video><audio src="s.mp3"></audio>`,
			"v.mp4:media p.jpg:media t.vtt:media s.mp3:media"},
		{"icons and preloads", `<link rel="icon" href="fav.ico"><link rel="preload" as="font" href="x.woff2"><link rel="modulepreload" href="m.js">`,
			"fav.ico:media x.woff2:font m.js:code/module"},
		{"svg", `<svg><use href="sprite.svg#a"/><image xlink:href="i.png"/></svg>`, "sprite.svg#a:media i.png:media"},
		{"links and forms are not loaded", `<a href="other.html">x</a><form action="post.php"></form><link rel="canonical" href="c.html">`, ""},
		{"a comment is not loaded", `<!-- <img src="no.png"> -->`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			refs, _ := refsOfHTML([]byte(tc.html))
			if got := refsText(refs); got != tc.want {
				t.Errorf("got  %q\nwant %q", got, tc.want)
			}
		})
	}
}

func TestRefsOfCSSAndModules(t *testing.T) {
	css := `/* url(no.png) */ @import url("a.css"); @IMPORT 'b.css' screen; .x { background: URL( c.png ) } @font-face { src: url(d.ttf?v=1) }`
	if got, want := refsText(refsOfCSS([]byte(css))), "b.css:code/css a.css:code/css c.png:media d.ttf?v=1:font"; got != want {
		t.Errorf("css: got %q, want %q", got, want)
	}
	js := `import a from "./a.js"
import { b, c } from '../b.js'
import * as d from "./d.js"
import "./side.js"
export { e } from "./e.js"
export * from "./f.js"
import react from "react"
const g = await import("./g.js")`
	want := "./a.js:code/module ../b.js:code/module ./d.js:code/module ./side.js:code/module ./e.js:code/module ./f.js:code/module ./g.js:code/module"
	if got := refsText(refsOfModule([]byte(js))); got != want {
		t.Errorf("modules: got %q\nwant %q", got, want)
	}
}

func TestResolveRef(t *testing.T) {
	for _, tc := range []struct {
		from, url, want string
		place           refPlace
	}{
		{"", "style.css", "style.css", placeInside},
		{"", "./img/a.png?v=2#x", "img/a.png", placeInside},
		{"css", "../img/a.png", "img/a.png", placeInside},
		{"css", "fonts/f.woff2", "css/fonts/f.woff2", placeInside},
		{"", "a%20b.png", "a b.png", placeInside},
		{"", "sub/%2e%2e/a.css", "a.css", placeInside},
		{"", "../up.css", "", placeOutside},
		{"", "%2e%2e/up.css", "", placeOutside},
		{"", "%2E%2E%2Fup.css", "", placeOutside},
		{"css", "../../up.css", "", placeOutside},
		{"", "/abs.css", "", placeOutside},
		{"", "/Users/me/.ssh/id_rsa", "", placeOutside},
		{"", `img\..\..\up.css`, "", placeOutside},
		{"", "a%00.css", "", placeOutside},
		{"", "file:///etc/passwd", "", placeNone},
		{"", "FILE:/etc/passwd", "", placeNone},
		{"", "https://example.com/a.css", "", placeNone},
		{"", "//example.com/a.css", "", placeNone},
		{"", "data:image/png;base64,AAAA", "", placeNone},
		{"", "#frag", "", placeNone},
		{"", "img/", "", placeNone},
		{"", ".", "", placeNone},
		{"", "", "", placeNone},
	} {
		got, place := resolveRef(tc.from, tc.url)
		if got != tc.want || place != tc.place {
			t.Errorf("resolveRef(%q, %q) = %q, %d; want %q, %d", tc.from, tc.url, got, place, tc.want, tc.place)
		}
	}
}

// A page much larger than any is read only as far as maxPageParse; the tokenizer copes with any
// text.
func TestRefsOfHTMLAnyText(t *testing.T) {
	for _, html := range []string{"<", "<img src=", `<img src="a.png`, "<script type=module>import x from './a.js", "\x00\xff<style>url("} {
		_, _ = refsOfHTML([]byte(html))
	}
	got, _ := refsOfHTML([]byte(`<img src="a.png`))
	if slices.ContainsFunc(got, func(r rawRef) bool { return r.url == "" }) {
		t.Errorf("an empty URL: %v", got)
	}
}

// The first <base> with an href is the folder that a page's URLs go from.
func TestBaseFolder(t *testing.T) {
	if _, base := refsOfHTML([]byte(`<base target="_top"><base href="sub/"><base href="other/"><img src="a.png">`)); base != "sub/" {
		t.Errorf("base %q, want the first with an href", base)
	}
	for _, tc := range []struct {
		href  string
		want  string
		place refPlace
	}{
		{"", "", placeInside},
		{"#top", "", placeInside},
		{"sub/", "sub", placeInside},
		{"sub/page.html", "sub", placeInside},
		{"./a/b/../c/", "a/c", placeInside},
		{"sub/../", "", placeInside},
		{"../", "", placeOutside},
		{"sub/../../x/", "", placeOutside},
		{"%2e%2e/", "", placeOutside},
		{"/", "", placeOutside},
		{"/site/", "", placeOutside},
		{`sub\`, "", placeOutside},
		{"https://cdn.example/", "", placeNone},
		{"//cdn.example/", "", placeNone},
		{"file:///etc/", "", placeNone},
		{"data:text/html,x", "", placeInside},
		{"javascript:void(0)", "", placeInside},
		{"%zz/", "", placeInside},
	} {
		got, place := baseFolder(tc.href)
		if got != tc.want || place != tc.place {
			t.Errorf("baseFolder(%q) = %q, %d; want %q, %d", tc.href, got, place, tc.want, tc.place)
		}
	}
}
