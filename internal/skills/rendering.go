package skills

import (
	"fmt"
	"io"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/bridge"
	"github.com/alexwaumann/code-foundry/internal/pagelib"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Rendering is one thing the thread view (or a File tab, reached from it) shows, for the entry
// skill's reference/rendering.md.
type Rendering struct {
	Name string
	What string
}

// Renderings is what the GUI renders for a thread's model to rely on. It is kept by hand: what
// the window draws lives in the frontend, which the daemon cannot list. Keep it honest: check gui/frontend/src (components/thread/Code.tsx,
// components/markdown/Markdown.tsx, lib/inlineHtml.ts, lib/codeActions.ts, lib/pathChips.ts,
// components/thread/ToolDetail.tsx, components/files/) before adding or changing a line,
// and say what does not render too.
var Renderings = slices.Concat(renderings, pageLibrary(), renderingsAfter)

var renderings = []Rendering{
	{"markdown", "GitHub-flavoured markdown in replies: headings, lists, task lists, tables (scroll sideways), " +
		"strikethrough, links (absolute ones open in the browser). Raw HTML shows as text, except the inline " +
		"tags kbd, sub, sup, mark, small, ins, del, s, u and br."},
	{"code", "Fenced code with syntax highlighting and a Copy button. A finished bash, sh, shell, zsh or " +
		"console (`$ ` lines) block in your reply also gets Run in terminal, which runs it in a terminal tab beside the thread."},
	{"paths", "A file path in prose, inline code or a relative link (with :line, :line:col or #L12-L30) becomes " +
		"a chip; clicking it opens the file in a File tab at that line."},
	{"images", "https images (![alt](https://…)) render inline in a reply. A local image's path in prose or inline code is " +
		"a chip that opens the image in the File tab; markdown image syntax with a local path (![](a.png)) shows only a label that does not open. " +
		"A Read of an image shows it in the tool's detail; the user's attached images show as tiles."},
	{"pdfs", "The user's attached PDFs show a first-page thumbnail and page count. A PDF path chip opens it in the " +
		"File tab, which draws its pages. Replies do not render PDFs inline."},
	{"html", "An .html or .htm file opens rendered and interactive in the File tab (scripts on, sandboxed, served " +
		"by the daemon's preview), through its path chip or file.open; a toggle shows the source. A page that links " +
		"<link rel=\"stylesheet\" href=\"/cf/v1/theme.css\"> gets the user's theme: the type-role classes (.text-body…) and the variables " +
		"a page can rely on (" + pageTokens() + "; the others in it are internal and can change); /cf/v1/theme.json has the colors for scripts. " +
		"On a theme change a page with the bridge script (below) keeps its state and hears of it in cf.onTheme(fn); any other reloads. " +
		"The frame's prefers-color-scheme is the app's scheme, but paint with the variables, not fixed colors " +
		"or prefers-color-scheme blocks. artifact.attach adds a card that opens it."},
	{"visual", "Proactively illustrate comparisons, trends and explanations with code-foundry thread.visual.add --html - (stdin, 256 KiB). Each call saves a separate immutable reply snapshot. Supply a responsive HTML fragment with inline layout and color styles, var(--cf-text), var(--cf-accent), var(--cf-border), SVG charts with viewBox, details/summary, or <div data-tabs><section data-tab='A'>…</section><section data-tab='B'>…</section></div>. No scripts, style sheets, links, images, forms, network, storage or app calls. Use a Page for those."},
	{"bridge", "A page shown with artifact.attach can call Code Foundry: <script src=\"" + bridge.Path + "\"></script> gives window.cf. " +
		"await cf.ready, then cf.thread is {id, name} and cf.theme {id, scheme, vars}. " +
		"Every call gives {ok: true, data, message?} or {ok: false, code, error}, and none of them rejects; code is one of " + codeNames() + ". " +
		"cf.read(name, args, {select, signal}) reads; cf.watch(name, args, fn, {select}) calls fn with the same now and after each change, and returns " +
		"what stops it; cf.invoke(name, args, {yes, signal}) does an action or opens something: pull requests, threads, files, git and more " +
		"(" + strings.Join([]string{pageapi.PRList.Name, pageapi.FileStat.Name, pageapi.ThreadOpen.Name}, ", ") + "), the fields in select only. Watch for live data. " +
		"cf.run(verb, {flag: value}, {yes, timeout, signal}) runs any command that is none of those operations, as your thread's CLI would (the same verbs and flags; values are strings, numbers, " +
		"booleans or a list of these), data being what the verb prints with --json (zero fields left out). " +
		"What changes anything (every action, and all verbs but reads such as settings get) runs only from a click or key press in the page, within 5 seconds of it, so " +
		"a quick read awaited first still counts. The app's own dialog asks the user where a confirmation is needed; {yes: true} " +
		"answers it up front, only for a button that says exactly what it does or a user who wants no question. " +
		"cf.onTheme(fn) hears theme changes (the script applies them and acks); the card follows the page's height by itself " +
		"(cf.resize() forces it). cf.storage(prefix) is the page file's storage, kept by Code Foundry (256 KiB): it persists across " +
		"reloads and app restarts, every thread showing the file sees the same data, and another page file has its own; " +
		"get/keys answer at once, after cf.ready; set/remove/clear give a result as every call does, too-large when it is full; .onChange(fn) calls fn(keys) now and when another open copy " +
		"of the page (its card, a tab) changed keys, never for its own writes; raw localStorage lasts only until the app quits. " +
		"A page runs only while it is on screen, so no background " +
		"work: a wake (thread subscribe) or a plugin. " +
		"cf.fetch(url, {method, headers, body, timeout}) makes an HTTP request from Code Foundry, not the page, so the API's CORS rules never " +
		"block it (a page's own fetch fails for any API that does not allow the pages origin, most internal ones); it needs no click, " +
		"its data is {status, statusText, url, headers, text(), json()} (the body whole, text and json answer at once) for every status, so a 404 is ok: true with " +
		"data.status 404. Without an answer it is ok: false: invalid (a bad URL, a refused host: this Mac's own and link-local addresses; private networks are allowed), unavailable (no connection) " +
		"or timeout (30 s by default, 120 s at most); bodies up to 1 MiB out and 8 MiB back; no cookies or Origin are sent. " +
		"cf.copyText(text) copies text on a click or key press and resolves to whether it did. " +
		"Sign-in redirects (SSO, OAuth) do not work in the frame: ask the user for a token instead, keep it in cf.storage and send it " +
		"in a header with cf.fetch."},
}

// pageLibrary is the page library: React pages with the app's components, a line per
// import specifier and per file a page names.
func pageLibrary() []Rendering {
	out := []Rendering{{"react pages", "A page shown with artifact.attach can be a React app with the app's own components and no build step: " +
		"<script src=\"" + pagelib.JSXPath + "\"></script> in <head>, then the code in <script type=\"text/tsx\"> (modules, run in order) importing " +
		"the specifiers below; link /cf/v1/theme.css then " + pagelib.UICSSPath + " for the app's look. A mockup of another product skips both " +
		"stylesheets and brings its own CSS. v1 in these addresses means " + pagelib.ContainsText() + ": a new major version of one of them gets " +
		"another number, and v1 stays served, as do the addresses from before there was a number (/cf/jsx.js), which are v1. The code-foundry-pages skill has the skeletons and reference/components.md every component."}}
	for _, im := range pagelib.ImportMap {
		out = append(out, Rendering{im.Specifier, im.Path + ": " + im.What + "."})
	}
	return append(out,
		Rendering{pagelib.JSXPath, "the loader: installs that import map (unless the page has its own), transforms text/tsx, text/jsx and " +
			"text/babel scripts (TypeScript and JSX, Sucrase) and runs them as modules in document order; a syntax, import or uncaught " +
			"error shows in a box in the page."},
		Rendering{pagelib.UICSSPath, "@cf/ui's stylesheet, after /cf/v1/theme.css: the app's Tailwind utilities (bg-cf-*, text-cf-*, the type " +
			"roles, rounded-pane…) and everyday layout and spacing classes."},
		Rendering{pagelib.TailwindPath, "optional: the Tailwind v4 browser runtime with the app's theme, so any utility works (arbitrary " +
			"values too), generated in the page; <style type=\"text/tailwindcss\"> adds rules (no @import)."},
	)
}

var renderingsAfter = []Rendering{
	{"themes", "theme save run from your thread adds a theme card to your conversation: the theme's swatches, its contrast check, " +
		"Undo (back to what the slot showed just before: another theme, or the colors the save replaced) and Edit (the Themes page's editor). When the save changes what a slot shows (--apply onto " +
		"another theme, or new colors for the theme in use) the user also gets a toast with Undo and Edit. A later save of the same theme adds a new card. " +
		"The save prints the app's contrast check of the file (failing pairs, stale pins) while the app is open; theme list <id> prints it again."},
	{"edits", "Edit, MultiEdit, Write and NotebookEdit calls show as diffs in the timeline."},
	{"file tab", "Opened by a path chip the user clicks, or by file.open (diff.open for a changed file's diff). " +
		"It renders markdown, images, PDFs and HTML, and highlights other text files; the user can edit a text file there, and file.open --edit asks them to."},
	{"not rendered", "Math (LaTeX) and mermaid or other diagrams show as text or code; data: URI images and raw " +
		"HTML blocks do not render."},
}

// pageTokens are theme.PageTokens, a group at a time: "surfaces: --cf-canvas, …; text: …".
func pageTokens() string {
	groups := make([]string, len(theme.PageTokens))
	for i, g := range theme.PageTokens {
		groups[i] = strings.ToLower(g.Name) + ": " + strings.Join(g.Tokens, ", ")
	}
	return strings.Join(groups, "; ")
}

// codeNames are the codes of a page's calls, as a list in a sentence.
func codeNames() string {
	names := make([]string, len(pageapi.ErrorCodes()))
	for i, code := range pageapi.ErrorCodes() {
		names[i] = string(code)
	}
	return strings.Join(names, ", ")
}

// renderingReference renders what the app draws of a thread's replies and pages, a line of
// Renderings each.
func renderingReference(w io.Writer, src Sources) {
	header(w, "What the app renders", "own list of what its window draws", src)
	fmt.Fprintln(w)
	fmt.Fprintln(w, "What the user sees of your replies and files in the app.")
	fmt.Fprintln(w)
	for _, r := range Renderings {
		fmt.Fprintf(w, "- **%s**: %s\n", r.Name, r.What)
	}
}
