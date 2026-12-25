package artifact

import (
	"bytes"
	"net/url"
	"path"
	"regexp"
	"strings"

	"golang.org/x/net/html"
)

// The files a page refers to by a relative URL, for the versions that keep them beside it
// (assets.go). What a version keeps is what the page loads as it opens: its styles, scripts,
// fonts, images and media. What a script fetches as it runs, and what a link leads to, are not
// in the text, and are not kept.

// refClass is what a referred file is, in the order they are kept: what is cut by a cap hurts
// least that way.
type refClass int

const (
	refCode  refClass = iota // a stylesheet or a script
	refFont                  // a font, from a stylesheet
	refMedia                 // an image, a video, a sound, an icon, a frame
)

// refSyntax is how a referred file is read for the files it refers to in turn.
type refSyntax int

const (
	syntaxNone   refSyntax = iota
	syntaxCSS              // url() and @import
	syntaxModule           // import and export ... from, and import()
)

// rawRef is a URL as the text has it, and what it is.
type rawRef struct {
	url    string
	class  refClass
	syntax refSyntax
}

// refsOfHTML are the URLs that page refers to for what it loads, with those in its inline styles
// and module scripts, and the href of its first <base> ("" for none), which they go from.
func refsOfHTML(page []byte) (out []rawRef, base string) {
	baseSet := false
	add := func(u string, class refClass, syntax refSyntax) {
		if u = strings.TrimSpace(u); u != "" {
			out = append(out, rawRef{url: u, class: class, syntax: syntax})
		}
	}
	z := html.NewTokenizer(bytes.NewReader(page))
	inStyle, inModule := false, false
	for {
		switch z.Next() {
		case html.ErrorToken:
			return out, base
		case html.TextToken:
			// The tokenizer gives a <style> or <script>'s text raw, in one or more pieces.
			switch {
			case inStyle:
				out = append(out, refsOfCSS(z.Text())...)
			case inModule:
				out = append(out, refsOfModule(z.Text())...)
			}
		case html.EndTagToken:
			inStyle, inModule = false, false
		case html.StartTagToken, html.SelfClosingTagToken:
			t := z.Token()
			attrOK := func(name string) (string, bool) {
				for _, a := range t.Attr {
					if a.Namespace == "" && strings.EqualFold(a.Key, name) || a.Namespace == "xlink" && name == "xlink:href" && a.Key == "href" {
						return a.Val, true
					}
				}
				return "", false
			}
			attr := func(name string) string { v, _ := attrOK(name); return v }
			if s := attr("style"); s != "" {
				out = append(out, refsOfCSS([]byte(s))...)
			}
			switch t.Data {
			case "base":
				// The first one with an href counts, wherever it is (the HTML standard).
				if h, ok := attrOK("href"); ok && !baseSet {
					base, baseSet = h, true
				}
			case "style":
				inStyle = t.Type == html.StartTagToken
			case "script":
				module := strings.EqualFold(strings.TrimSpace(attr("type")), "module")
				if module {
					add(attr("src"), refCode, syntaxModule)
				} else {
					add(attr("src"), refCode, syntaxNone)
				}
				inModule = module && t.Type == html.StartTagToken && attr("src") == ""
			case "link":
				linkRef(attr("rel"), attr("as"), attr("href"), add)
			case "img", "source":
				add(attr("src"), refMedia, syntaxNone)
				for _, u := range srcset(attr("srcset")) {
					add(u, refMedia, syntaxNone)
				}
			case "video":
				add(attr("src"), refMedia, syntaxNone)
				add(attr("poster"), refMedia, syntaxNone)
			case "audio", "track", "embed", "iframe":
				add(attr("src"), refMedia, syntaxNone)
			case "input":
				if strings.EqualFold(attr("type"), "image") {
					add(attr("src"), refMedia, syntaxNone)
				}
			case "object":
				add(attr("data"), refMedia, syntaxNone)
			case "image", "use", "feimage":
				if h := attr("href"); h != "" {
					add(h, refMedia, syntaxNone)
				} else {
					add(attr("xlink:href"), refMedia, syntaxNone)
				}
			}
		}
	}
}

// linkRef adds what a <link> loads: a stylesheet, an icon, a module or a preload.
func linkRef(rel, as, href string, add func(string, refClass, refSyntax)) {
	for r := range strings.FieldsSeq(strings.ToLower(rel)) {
		switch r {
		case "stylesheet":
			add(href, refCode, syntaxCSS)
		case "modulepreload":
			add(href, refCode, syntaxModule)
		case "icon", "apple-touch-icon", "mask-icon":
			add(href, refMedia, syntaxNone)
		case "preload", "prefetch":
			switch strings.ToLower(strings.TrimSpace(as)) {
			case "style":
				add(href, refCode, syntaxCSS)
			case "script":
				add(href, refCode, syntaxNone)
			case "font":
				add(href, refFont, syntaxNone)
			case "image", "video", "audio", "track":
				add(href, refMedia, syntaxNone)
			}
		}
	}
}

// srcset are the URLs of a srcset attribute: candidates split by commas, each a URL and maybe a
// width or a density after it.
func srcset(s string) []string {
	var out []string
	for c := range strings.SplitSeq(s, ",") {
		if f := strings.Fields(c); len(f) > 0 {
			out = append(out, f[0])
		}
	}
	return out
}

var (
	cssComment = regexp.MustCompile(`(?s)/\*.*?\*/`)
	// cssURL is url(x), url('x') or url("x"); 2 the URL.
	cssURL = regexp.MustCompile(`(?i)url\(\s*(['"]?)([^'")]*)['"]?\s*\)`)
	// cssImport is @import "x" or @import 'x'; @import url(x) is a cssURL. 2 the URL.
	cssImport = regexp.MustCompile(`(?i)@import\s+(['"])([^'"]*)['"]`)
	// cssImportURL is the start of @import url(x), which imports a sheet as cssImport does.
	cssImportURL = regexp.MustCompile(`(?i)@import\s+url\(`)
)

// refsOfCSS are the URLs that a stylesheet loads: another sheet that it imports, fonts, images.
func refsOfCSS(css []byte) []rawRef {
	css = cssComment.ReplaceAll(css, nil)
	var out []rawRef
	imported := map[int]bool{}
	for _, m := range cssImport.FindAllSubmatchIndex(css, -1) {
		out = append(out, rawRef{url: string(css[m[4]:m[5]]), class: refCode, syntax: syntaxCSS})
	}
	for _, m := range cssImportURL.FindAllIndex(css, -1) {
		imported[m[1]-len("url(")] = true
	}
	for _, m := range cssURL.FindAllSubmatchIndex(css, -1) {
		u := strings.TrimSpace(string(css[m[4]:m[5]]))
		switch {
		case imported[m[0]]:
			out = append(out, rawRef{url: u, class: refCode, syntax: syntaxCSS})
		case isFont(u):
			out = append(out, rawRef{url: u, class: refFont})
		default:
			out = append(out, rawRef{url: u, class: refMedia})
		}
	}
	return out
}

// isFont reports whether a URL names a font file, by its extension.
func isFont(u string) bool {
	p, _, _ := strings.Cut(u, "?")
	p, _, _ = strings.Cut(p, "#")
	switch strings.ToLower(path.Ext(p)) {
	case ".woff", ".woff2", ".ttf", ".otf", ".eot":
		return true
	}
	return false
}

var (
	// moduleFrom is import ... from "x", export ... from "x" and import "x"; 1 the specifier.
	moduleFrom = regexp.MustCompile(`(?:\bimport|\bexport)\b[^'";]*?\bfrom\s*['"]([^'"\n]+)['"]|\bimport\s*['"]([^'"\n]+)['"]`)
	// moduleDynamic is import("x"); 1 the specifier.
	moduleDynamic = regexp.MustCompile(`\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)`)
)

// refsOfModule are the modules that a module imports by a relative path. A bare name ("react")
// is for an import map or a bundler, and names no file beside the page.
func refsOfModule(js []byte) []rawRef {
	var out []rawRef
	add := func(spec string) {
		if strings.HasPrefix(spec, "./") || strings.HasPrefix(spec, "../") || strings.HasPrefix(spec, "/") {
			out = append(out, rawRef{url: spec, class: refCode, syntax: syntaxModule})
		}
	}
	for _, m := range moduleFrom.FindAllSubmatch(js, -1) {
		if len(m[1]) > 0 {
			add(string(m[1]))
		} else {
			add(string(m[2]))
		}
	}
	for _, m := range moduleDynamic.FindAllSubmatch(js, -1) {
		add(string(m[1]))
	}
	return out
}

// refPlace is where a URL leads, from a file in the page's folder.
type refPlace int

const (
	placeNone    refPlace = iota // no file: another scheme, a fragment, nothing
	placeInside                  // a file in the page's folder or below it
	placeOutside                 // a file above the page's folder, or by an absolute path
)

// baseFolder is the folder that a page's <base href> makes its relative URLs go from, as
// resolveRef takes it, and where that folder is: placeInside for none, or one in the page's folder
// or below it; placeOutside for one above it or by an absolute path; placeNone for another host or
// scheme, where a relative URL names no file beside the page. A base that a browser would not
// take (one that does not parse, a data: or javascript: URL) is none.
func baseFolder(href string) (string, refPlace) {
	href = strings.TrimSpace(href)
	if href == "" || strings.HasPrefix(href, "#") || strings.HasPrefix(href, "?") {
		return "", placeInside
	}
	if strings.ContainsAny(href, "\\\x00") {
		return "", placeOutside
	}
	u, err := url.Parse(href)
	if err != nil {
		return "", placeInside
	}
	switch s := strings.ToLower(u.Scheme); {
	case s == "data" || s == "javascript":
		return "", placeInside
	case s != "" || u.Host != "" || strings.HasPrefix(href, "//"):
		return "", placeNone
	case u.Path == "":
		return "", placeInside
	case strings.HasPrefix(u.Path, "/"):
		return "", placeOutside
	}
	dir := u.Path
	if !strings.HasSuffix(dir, "/") {
		dir = path.Dir(dir) // a base names a file: its folder is what URLs go from
	}
	switch dir = path.Clean(dir); {
	case dir == "..", strings.HasPrefix(dir, "../"):
		return "", placeOutside
	case dir == ".":
		return "", placeInside
	}
	return dir, placeInside
}

// resolveRef is the file that the URL u leads to from the folder from ("" for the page's own,
// else slash-separated below it): a path below the page's folder, cleaned, for placeInside.
//
// A scheme (data:, https:, file:) is no file beside the page. Neither is a URL that starts with
// "//" (another host). One that starts with "/" goes by the root of what serves the page, which a
// version does not have, and ".." above the page's folder leads out of it: those are
// placeOutside. The path is decoded as the server decodes it, so "%2e%2e" is "..".
func resolveRef(from, u string) (string, refPlace) {
	u = strings.TrimSpace(u)
	if u == "" || strings.HasPrefix(u, "#") || strings.HasPrefix(u, "?") {
		return "", placeNone
	}
	if strings.ContainsAny(u, "\\\x00") {
		return "", placeOutside
	}
	p, err := url.Parse(u)
	if err != nil {
		return "", placeNone
	}
	if p.Scheme != "" || p.Host != "" || strings.HasPrefix(u, "//") {
		return "", placeNone
	}
	if p.Path == "" {
		return "", placeNone
	}
	if strings.HasPrefix(p.Path, "/") {
		return "", placeOutside
	}
	if strings.ContainsRune(p.Path, 0) {
		return "", placeOutside
	}
	joined := path.Join(from, p.Path)
	if joined == ".." || strings.HasPrefix(joined, "../") {
		return "", placeOutside
	}
	if joined == "." || strings.HasSuffix(p.Path, "/") {
		return "", placeNone // a folder: the server's index.html, which a version does not keep
	}
	return joined, placeInside
}
