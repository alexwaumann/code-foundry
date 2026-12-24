// Package pageexport writes a page as one HTML file that shows the same outside Code Foundry
// (page.export). In the app a page loads its styles from the daemon (/cf/v1/theme.css, ui.css)
// and its own files from beside it; a copy of the file alone has none of them. The export puts
// them in: each stylesheet as a <style>, with the fonts and images it names as data: URLs, the
// page's own scripts and the Tailwind runtime as inline scripts, and its images as data: URLs.
//
// Everything is read as the page reads it in the app, through Fetch on the page's own origin
// (the pages listener, in the daemon's process), so the export reads nothing that the page
// could not: the grant's tree and the /cf/ routes. What is on another origin stays a link.
//
// What one file cannot hold is left as it is, and the result says so: the bridge, which only
// the app answers, and the page library's React modules, which are hundreds of files.
package pageexport

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"mime"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
	"golang.org/x/net/html/charset"
)

// MaxBytes is the most an export may be: the page with everything put into it.
const MaxBytes = 32 << 20

// ErrTooLarge is the error for a page that is over MaxBytes with its files in it.
var ErrTooLarge = fmt.Errorf("the page with its styles, scripts and images in it is over %d MiB", MaxBytes>>20)

// maxDepth is how deep stylesheets that @import others are followed.
const maxDepth = 8

// Fetch is what a URL on the page's own origin serves, as the page would get it in the app.
// Anything but a file is an error.
type Fetch func(ctx context.Context, u *url.URL) (body []byte, contentType string, err error)

// Result is an export.
type Result struct {
	HTML []byte
	// Warnings say what the file does not have, each once.
	Warnings []string
}

// Paths tell the files of the app apart by their path on the page's origin: Library says whether
// one is among the page library's React modules, which an export cannot hold, Bridge whether it
// is the bridge.
type Paths struct {
	Library func(path string) bool
	Bridge  func(path string) bool
}

// Export makes the page at page, a URL on its own origin, into one file.
func Export(ctx context.Context, page *url.URL, fetch Fetch, p Paths) (Result, error) {
	body, ctype, err := fetch(ctx, page)
	if err != nil {
		return Result{}, fmt.Errorf("read the page: %w", err)
	}
	r, err := charset.NewReader(bytes.NewReader(body), ctype)
	if err != nil {
		return Result{}, fmt.Errorf("read the page: %w", err)
	}
	doc, err := html.Parse(r)
	if err != nil {
		return Result{}, fmt.Errorf("read the page: %w", err)
	}
	e := &exporter{ctx: ctx, origin: page, fetch: fetch, paths: p, size: len(body)}
	base := page
	if b := find(doc, atom.Base); b != nil {
		if u, err := page.Parse(strings.TrimSpace(attr(b, "href"))); err == nil && attr(b, "href") != "" {
			base = u
		}
	}
	e.walk(doc, base)
	if e.err != nil {
		return Result{}, e.err
	}
	if body := find(doc, atom.Body); body != nil {
		for _, s := range e.deferred {
			body.AppendChild(s)
		}
	}
	utf8Meta(doc)
	var out bytes.Buffer
	if err := html.Render(&out, doc); err != nil {
		return Result{}, err
	}
	if out.Len() > MaxBytes {
		return Result{}, ErrTooLarge
	}
	return Result{HTML: out.Bytes(), Warnings: e.warnings}, nil
}

type exporter struct {
	ctx      context.Context
	origin   *url.URL
	fetch    Fetch
	paths    Paths
	warnings []string
	// deferred are scripts that ran after the document was read: inline, they go at the end of
	// the body, where they run at about that time.
	deferred []*html.Node
	size     int
	err      error
}

func (e *exporter) warn(format string, args ...any) {
	w := fmt.Sprintf(format, args...)
	if !slices.Contains(e.warnings, w) {
		e.warnings = append(e.warnings, w)
	}
}

// own is ref resolved against base, when it is a file of the page's own origin: nil for one
// elsewhere, and for what is no file (a data: URL, a fragment).
func (e *exporter) own(base *url.URL, ref string) *url.URL {
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.HasPrefix(ref, "#") {
		return nil
	}
	u, err := base.Parse(ref)
	if err != nil || u.Scheme != e.origin.Scheme || u.Host != e.origin.Host {
		return nil
	}
	u.Fragment = ""
	return u
}

// get is what u serves, counted toward MaxBytes; false, with a warning, for what it cannot read.
func (e *exporter) get(u *url.URL) ([]byte, string, bool) {
	if e.err != nil {
		return nil, "", false
	}
	if err := e.ctx.Err(); err != nil {
		e.err = err
		return nil, "", false
	}
	body, ctype, err := e.fetch(e.ctx, u)
	if err != nil {
		e.warn("%s is left out: %v", u.Path, err)
		return nil, "", false
	}
	if e.size += len(body); e.size > MaxBytes {
		e.err = ErrTooLarge
		return nil, "", false
	}
	return body, ctype, true
}

// data is u as a data: URL, or ref as it was when u cannot be read.
func (e *exporter) data(base *url.URL, ref string) string {
	u := e.own(base, ref)
	if u == nil {
		return ref
	}
	body, ctype, ok := e.get(u)
	if !ok {
		return ref
	}
	mt, _, err := mime.ParseMediaType(ctype)
	if err != nil || mt == "" {
		mt = "application/octet-stream"
	}
	frag := ""
	if parsed, err := base.Parse(strings.TrimSpace(ref)); err == nil && parsed.Fragment != "" {
		frag = "#" + parsed.EscapedFragment()
	}
	return "data:" + mt + ";base64," + base64.StdEncoding.EncodeToString(body) + frag
}

// srcset is a srcset with each of its own images as a data: URL.
func (e *exporter) srcset(base *url.URL, set string) string {
	parts := strings.Split(set, ",")
	for i, p := range parts {
		fields := strings.Fields(p)
		if len(fields) == 0 {
			continue
		}
		fields[0] = e.data(base, fields[0])
		parts[i] = strings.Join(fields, " ")
	}
	return strings.Join(parts, ", ")
}

var (
	cssImport = regexp.MustCompile(`@import\s+(?:url\(\s*(['"]?)([^'")]*)['"]?\s*\)|(['"])([^'"]*)['"])\s*([^;]*);`)
	cssURL    = regexp.MustCompile(`url\(\s*(['"]?)([^'")]*)['"]?\s*\)`)
)

// css is a stylesheet read from base with what it imports in it, and what it names by url() as
// data: URLs.
func (e *exporter) css(text string, base *url.URL, depth int) string {
	text = cssImport.ReplaceAllStringFunc(text, func(m string) string {
		g := cssImport.FindStringSubmatch(m)
		ref, media := g[2]+g[4], strings.TrimSpace(g[5])
		u := e.own(base, ref)
		if u == nil || depth >= maxDepth {
			return m
		}
		body, _, ok := e.get(u)
		if !ok {
			return m
		}
		inner := e.css(string(body), u, depth+1)
		if media != "" {
			return "@media " + media + " {\n" + inner + "\n}"
		}
		return inner
	})
	return cssURL.ReplaceAllStringFunc(text, func(m string) string {
		g := cssURL.FindStringSubmatch(m)
		if d := e.data(base, g[2]); d != g[2] {
			return `url("` + d + `")`
		}
		return m
	})
}

// moduleImports finds an import or a re-export by path in a module's text.
var moduleImports = regexp.MustCompile(`(?m)(^|[;}\s])(import\s*[\w{*"'(]|export\s*[{*][^;]*from\s*["'])`)

func (e *exporter) walk(n *html.Node, base *url.URL) {
	for c := n.FirstChild; c != nil && e.err == nil; {
		next := c.NextSibling
		if c.Type == html.ElementNode {
			e.element(c, base)
		}
		if c.Parent != nil { // not taken out
			e.walk(c, base)
		}
		c = next
	}
}

func (e *exporter) element(n *html.Node, base *url.URL) {
	if s, ok := attrOK(n, "style"); ok {
		setAttr(n, "style", e.css(s, base, 0))
	}
	switch n.DataAtom {
	case atom.Link:
		e.link(n, base)
	case atom.Style:
		if c := n.FirstChild; c != nil && c.Type == html.TextNode {
			c.Data = e.css(c.Data, base, 0)
		}
	case atom.Script:
		e.script(n, base)
	case atom.Img, atom.Source, atom.Input, atom.Audio, atom.Video, atom.Track:
		for _, k := range []string{"src", "poster"} {
			if v, ok := attrOK(n, k); ok {
				setAttr(n, k, e.data(base, v))
			}
		}
		if v, ok := attrOK(n, "srcset"); ok {
			setAttr(n, "srcset", e.srcset(base, v))
		}
	case atom.Image: // SVG's
		for _, k := range []string{"href", "xlink:href"} {
			if v, ok := attrOK(n, k); ok {
				setAttr(n, k, e.data(base, v))
			}
		}
	case atom.Iframe:
		if u := e.own(base, attr(n, "src")); u != nil {
			e.warn("the page in its frame (%s) is not in the file", u.Path)
		}
	}
}

func (e *exporter) link(n *html.Node, base *url.URL) {
	rel := strings.Fields(strings.ToLower(attr(n, "rel")))
	u := e.own(base, attr(n, "href"))
	switch {
	case u == nil:
	case slices.Contains(rel, "stylesheet"):
		body, _, ok := e.get(u)
		if !ok {
			return
		}
		style := &html.Node{Type: html.ElementNode, Data: "style", DataAtom: atom.Style}
		if m := attr(n, "media"); m != "" {
			setAttr(style, "media", m)
		}
		style.AppendChild(&html.Node{Type: html.TextNode, Data: e.css(string(body), u, 0)})
		n.Parent.InsertBefore(style, n)
		n.Parent.RemoveChild(n)
	case slices.ContainsFunc(rel, func(r string) bool { return strings.HasSuffix(r, "icon") }):
		setAttr(n, "href", e.data(base, attr(n, "href")))
	case slices.ContainsFunc(rel, func(r string) bool { return r == "preload" || r == "modulepreload" || r == "prefetch" }):
		n.Parent.RemoveChild(n) // its file is not beside the export
	}
}

func (e *exporter) script(n *html.Node, base *url.URL) {
	u := e.own(base, attr(n, "src"))
	if u == nil {
		return
	}
	switch {
	case e.paths.Bridge != nil && e.paths.Bridge(u.Path):
		e.warn("the bridge (%s) is left out: only the app answers it, so what the page asks of the app does not come", u.Path)
		n.Parent.RemoveChild(n)
		return
	case e.paths.Library != nil && e.paths.Library(u.Path):
		e.warn("the page runs on the page library's React modules (%s), which are hundreds of files and do not go into one: "+
			"the file has the page's styles, not what those scripts draw. page.open --browser shows all of it", u.Path)
		return
	}
	body, _, ok := e.get(u)
	if !ok {
		return
	}
	if strings.EqualFold(attr(n, "type"), "module") && moduleImports.Match(body) {
		e.warn("%s imports other modules, which do not go into one file: it is left out", u.Path)
		return
	}
	_, deferred := attrOK(n, "defer")
	_, async := attrOK(n, "async")
	for _, k := range []string{"src", "defer", "async", "integrity", "crossorigin"} {
		delAttr(n, k)
	}
	for c := n.FirstChild; c != nil; c = n.FirstChild {
		n.RemoveChild(c)
	}
	// The text of a <script> is raw: only "</script" could end it early.
	text := strings.ReplaceAll(string(body), "</script", `<\/script`)
	n.AppendChild(&html.Node{Type: html.TextNode, Data: text})
	if (deferred || async) && !strings.EqualFold(attr(n, "type"), "module") {
		n.Parent.RemoveChild(n)
		e.deferred = append(e.deferred, n)
	}
}

// utf8Meta makes the document say that it is UTF-8, which html.Render writes.
func utf8Meta(doc *html.Node) {
	head := find(doc, atom.Head)
	if head == nil {
		return
	}
	var metas []*html.Node
	collect(head, func(n *html.Node) bool {
		if n.DataAtom != atom.Meta {
			return false
		}
		_, cs := attrOK(n, "charset")
		return cs || strings.EqualFold(attr(n, "http-equiv"), "content-type")
	}, &metas)
	for _, m := range metas {
		m.Parent.RemoveChild(m)
	}
	meta := &html.Node{Type: html.ElementNode, Data: "meta", DataAtom: atom.Meta, Attr: []html.Attribute{{Key: "charset", Val: "utf-8"}}}
	head.InsertBefore(meta, head.FirstChild)
}

func find(n *html.Node, a atom.Atom) *html.Node {
	var out []*html.Node
	collect(n, func(c *html.Node) bool { return c.DataAtom == a }, &out)
	if len(out) == 0 {
		return nil
	}
	return out[0]
}

func collect(n *html.Node, match func(*html.Node) bool, out *[]*html.Node) {
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == html.ElementNode && match(c) {
			*out = append(*out, c)
		}
		collect(c, match, out)
	}
}

func attr(n *html.Node, key string) string {
	v, _ := attrOK(n, key)
	return v
}

func attrOK(n *html.Node, key string) (string, bool) {
	for _, a := range n.Attr {
		if attrKey(a) == key {
			return a.Val, true
		}
	}
	return "", false
}

func attrKey(a html.Attribute) string {
	if a.Namespace != "" {
		return a.Namespace + ":" + a.Key
	}
	return a.Key
}

func setAttr(n *html.Node, key, val string) {
	for i, a := range n.Attr {
		if attrKey(a) == key {
			n.Attr[i].Val = val
			return
		}
	}
	n.Attr = append(n.Attr, html.Attribute{Key: key, Val: val})
}

func delAttr(n *html.Node, key string) {
	n.Attr = slices.DeleteFunc(n.Attr, func(a html.Attribute) bool { return attrKey(a) == key })
}
