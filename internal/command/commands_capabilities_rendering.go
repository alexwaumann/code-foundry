package command

import (
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/bridge"
	"github.com/alexwaumann/code-foundry/internal/pagelib"
)

// Rendering is one thing the thread view (or a File tab, reached from it)
// shows, for daemon.capabilities --group rendering.
type Rendering struct {
	Name string `json:"name"`
	What string `json:"what"`
}

// Renderings is what the GUI renders for a thread's model to rely on. It is the one
// hand-kept capabilities group: what the window draws lives in the frontend, which the
// daemon cannot list. Keep it honest: check gui/frontend/src (components/thread/Code.tsx,
// components/pr/Markdown.tsx, lib/inlineHtml.ts, lib/codeActions.ts, lib/pathChips.ts,
// components/thread/ToolDetail.tsx, components/files/) before adding or changing a line,
// and say what does not render too. docs/notes/control-4-capabilities.md.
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
		"by the daemon's preview), through its path chip or view.open.file; a toggle shows the source. A page that links " +
		"<link rel=\"stylesheet\" href=\"/cf/theme.css\"> gets the user's theme: --cf-* variables (surfaces, text, accent, " +
		"status colors, sidebar, diff, charts), the shadcn names (--background, --card…), radii and type-role classes " +
		"(.text-body…); /cf/theme.json has the same for scripts, and the frame is posted {type: \"cf:theme\", id, scheme, vars} " +
		"on load and on every theme change; a page that applies it replies {type: \"cf:theme:ack\"} and keeps its state, any other " +
		"reloads 300 ms later. The frame's prefers-color-scheme is the app's scheme, but paint with the variables, not fixed colors " +
		"or prefers-color-scheme blocks. view.inline adds a Page link that opens the dedicated viewer."},
	{"visual", "Proactively illustrate comparisons, trends and explanations with code-foundry view.visual --html - (stdin, 256 KiB). Each call saves a separate immutable reply snapshot. Supply a responsive HTML fragment with inline layout and color styles, var(--cf-text), var(--cf-accent), var(--cf-border), SVG charts with viewBox, details/summary, or <div data-tabs><section data-tab='A'>…</section><section data-tab='B'>…</section></div>. No scripts, style sheets, links, images, forms, network, storage or app calls. Use a Page for those."},
	{"bridge", "A page shown with view.inline can call Code Foundry: <script src=\"/cf/bridge.js\"></script> gives window.cf. " +
		"await cf.ready, then cf.thread is {id, name} and cf.theme {id, scheme, vars}. " +
		"cf.run(verb, {arg: value}) runs a command as your thread's CLI would (the same verbs and args; values are strings, numbers " +
		"or booleans, sent as strings) and resolves {text, json}, json being what the verb prints with --json (enum names such as " +
		"THREAD_STATUS_IDLE, ISO times, zero fields left out). A verb that changes anything (all but reads such as thread get, " +
		"settings get, pr checks) runs only from a click or key press in the page, within 5 seconds of it, so " +
		"a quick read awaited first still counts. The app's own dialog asks the user where a confirmation is needed; cf.run(verb, args, {yes: true}) " +
		"answers it up front, only for a button that says exactly what it does or a user who wants no question. " +
		"It rejects with {code, message}, code one of " + strings.Join(bridge.ErrorCodes, ", ") + " (unavailable: an unknown verb, " +
		"or a source the app does not hold now; invalid: a wrong or missing arg). " +
		"cf.read(name, args, {select, signal}) resolves {ok: true, data} or {ok: false, code, error} and never rejects; cf.watch(name, args, fn, {select}) " +
		"calls fn with the same now and after each change, and returns what stops it: pull requests, files, git and more (pr.dashboard, pr.detail, file.stat), " +
		"the fields in select only. Use it for live data; cf.on is for what it does not have yet. " +
		"cf.on(source, fn) calls fn with the source's current snapshot first (when it has one), then with the whole new snapshot " +
		"after each change, and returns an unsubscribe. Snapshots are the app's view models, not --json's shape: lower-case values " +
		"(idle), times as epoch ms in fields ending in AtMs. Sources: " + strings.Join(bridge.Sources, ", ") +
		" (thread: this thread's status and pending requests, not its items; ui: notices as they happen, no snapshot; ember: only " +
		"while Ember's board is open in the app, else the subscription is refused with unavailable and a message to show the user); " +
		"the code-foundry-pages skill's reference/sources.md lists every field. " +
		"cf.onTheme(fn) hears theme changes (the script applies them and acks); the card follows the page's height by itself " +
		"(cf.resize() forces it). cf.storage(prefix) is the page file's storage, kept by Code Foundry (256 KiB): it persists across " +
		"reloads and app restarts, every thread showing the file sees the same data, and another page file has its own; " +
		"get/keys answer at once, set/remove/clear return a Promise; .onChange(fn) calls fn(keys) now and when another open copy " +
		"of the page (its card, a tab) changed keys, never for its own writes; raw localStorage lasts only until the app quits. " +
		"A page runs only while it is on screen, so no background " +
		"work: a wake (thread subscribe) or a plugin. " +
		"cf.fetch(url, {method, headers, body, timeout}) makes an HTTP request from Code Foundry, not the page, so the API's CORS rules never " +
		"block it (a page's own fetch fails for any API that does not allow the pages origin, most internal ones); it needs no click, " +
		"resolves for every status with {status, ok, headers, text(), json()} (the body whole, text and json answer at once) and rejects " +
		"with invalid (a bad URL, a refused host: this Mac's own and link-local addresses; private networks are allowed), failed (no answer) " +
		"or timeout (30 s by default, 120 s at most); bodies up to 1 MiB out and 8 MiB back; no cookies or Origin are sent. " +
		"Sign-in redirects (SSO, OAuth) do not work in the frame: ask the user for a token instead, keep it in cf.storage and send it " +
		"in a header with cf.fetch."},
}

// pageLibrary is the page library (docs/notes/page-library.md): React pages with the app's
// components, a line per import specifier and per file a page names.
func pageLibrary() []Rendering {
	out := []Rendering{{"react pages", "A page shown with view.inline can be a React app with the app's own components and no build step: " +
		"<script src=\"" + pagelib.JSXPath + "\"></script> in <head>, then the code in <script type=\"text/tsx\"> (modules, run in order) importing " +
		"the specifiers below; link /cf/theme.css then " + pagelib.UICSSPath + " for the app's look. A mockup of another product skips both " +
		"stylesheets and brings its own CSS. The code-foundry-pages skill has the skeletons and reference/components.md every component."}}
	for _, im := range pagelib.ImportMap {
		out = append(out, Rendering{im.Specifier, im.Path + ": " + im.What + "."})
	}
	return append(out,
		Rendering{pagelib.JSXPath, "the loader: installs that import map (unless the page has its own), transforms text/tsx, text/jsx and " +
			"text/babel scripts (TypeScript and JSX, Sucrase) and runs them as modules in document order; a syntax, import or uncaught " +
			"error shows in a box in the page."},
		Rendering{pagelib.UICSSPath, "@cf/ui's stylesheet, after /cf/theme.css: the app's Tailwind utilities (bg-cf-*, text-cf-*, the type " +
			"roles, rounded-pane…) and everyday layout and spacing classes."},
		Rendering{pagelib.TailwindPath, "optional: the Tailwind v4 browser runtime with the app's theme, so any utility works (arbitrary " +
			"values too), generated in the page; <style type=\"text/tailwindcss\"> adds rules (no @import)."},
	)
}

var renderingsAfter = []Rendering{
	{"themes", "theme save run from your thread adds a theme card to your conversation: the theme's swatches, its contrast check, " +
		"Undo (back to what the slot showed just before: another theme, or the colors the save replaced) and Edit (the Themes page's editor). When the save changes what a slot shows (--apply onto " +
		"another theme, or new colors for the theme in use) the user also gets a toast with Undo and Edit. A later save of the same theme adds a new card. " +
		"The save prints the app's contrast check of the file (failing pairs, stale pins) while the app is open; theme check <id> prints it again."},
	{"edits", "Edit, MultiEdit, Write and NotebookEdit calls show as diffs in the timeline."},
	{"file tab", "Opened by a path chip the user clicks, or by view.open.file (view.open.diff for a changed file's diff). " +
		"It renders markdown, images, PDFs and HTML, and highlights other text files; the user can edit a text file there, and view.open.file --edit asks them to."},
	{"not rendered", "Math (LaTeX) and mermaid or other diagrams show as text or code; data: URI images and raw " +
		"HTML blocks do not render."},
}
