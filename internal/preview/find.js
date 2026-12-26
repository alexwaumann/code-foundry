// The find in a page: the text that the page has drawn, and all the items of a list that says them
// (cfView.onFind). It goes in front of the script that gives it the shell's messages: pageClient.js,
// which the app puts into a plugin's page and a self-contained one, or frame.js, which the daemon
// writes into every HTML page (frame.go). It leaves itself on the window for that script, which
// takes it from there before any script of the page runs. The bar is the shell's; the matching, the
// marks and the scrolling are done here, next to the document, and the shell hears only how many
// there are.
(() => {
  "use strict";
  /** @typedef {import("../../gui/frontend/src/pagelib/view").FindItems} FindItems */
  /** A piece of a text node, and where it is in the text that was read. @typedef {{node: Text, from: number, at: number, length: number}} Run */
  /** Text with a line break between blocks. @typedef {{text: string, lower?: string, runs: Run[]}} Read */
  /** In the document's order: drawn text, or a list's items. @typedef {{read: Read, box?: undefined} | {read?: undefined, box: Element, items: FindItems, texts: readonly unknown[]}} Part */
  /** `item` and `nth` in it are of a list; in drawn text only `start` and `end` count. @typedef {{part: number, item: number, nth: number, start: number, end: number}} Match */
  /** Where a match is, for when the page has been read again. @typedef {{node: Node, item: number, start: number, text?: unknown}} Place */
  /** @typedef {{codes: string[], key: string, meta: boolean, ctrl: boolean, alt: boolean, shift: boolean}} Key */

  /** As in the app's own finds (lib/fileFind.ts): the count says "10000+" past this many. */
  const MAX_MATCHES = 10_000;
  /** What is read of a page, in nodes and in characters. */
  const MAX_NODES = 300_000, MAX_TEXT = 8_000_000;
  /** How long one piece of work may hold up the page. */
  const SLICE_MS = 8;
  /** How long a changed page rests before it is read again, or this many times what that took. */
  const REST_MS = 100, REST_TIMES = 4;
  /** How long an item has to be drawn, and the frames that a match must hold still. */
  const REVEAL_MS = 3000, STILL = 3;
  /** WebKit misdraws a highlight in a run of about 10,000 characters, and each costs the length of its line on every frame. */
  const LONG_LINE = 5_000, MAX_LINE_PAINTS = 200, MAX_PAINTS = 2_000;
  const ALL = "cf-page-find", CURRENT = "cf-page-find-current";
  /** An HTML page that does not use the app's theme has none of its colours. */
  const COLOR = "var(--cf-warning, #f0a500)";
  const CSS_TEXT = `::highlight(${ALL}) { background-color: color-mix(in oklab, ${COLOR} 26%, transparent); }
::highlight(${CURRENT}) { background-color: ${COLOR}; color: var(--cf-warning-foreground, #1c1400); }`;
  /** They draw no text of the page, or text that no range can be in. */
  const SILENT = new Set(["script", "style", "noscript", "template", "title", "desc", "metadata", "textarea", "select", "datalist", "canvas", "video", "audio", "object", "iframe"]);
  /** Beside the items of a list: what the SDK says is none, and what its code view draws next to the lines. */
  const BESIDE = "[data-find-skip], [data-gutter], [data-separator], [data-annotation-content]";
  const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

  // Smart case, as lib/threadFind.ts has it, whose matchOffsets a test holds this to.
  /** @param {string} s */
  function fold(s) {
    const lower = s.toLowerCase();
    if (lower.length === s.length) return lower;
    let out = "";
    for (const ch of s) {
      const l = ch.toLowerCase();
      out += l.length === ch.length ? l : ch;
    }
    return out;
  }
  /** @param {string} query */
  function matcher(query) {
    const exact = /\p{Lu}/u.test(query);
    const needle = exact ? query : fold(query);
    /** Where it is in a text, left to right and not overlapping. @param {string} text @param {string} [lower] */
    const starts = (text, lower) => {
      /** @type {number[]} */
      const found = [];
      if (!needle || text.length < needle.length) return found;
      const hay = exact ? text : lower ?? fold(text);
      for (let i = hay.indexOf(needle); i >= 0 && found.length <= MAX_MATCHES; i = hay.indexOf(needle, i + needle.length)) found.push(i);
      return found;
    };
    return { length: needle.length, starts };
  }

  /** Text as it is drawn: spaces as one where the page draws one. */
  function reader() {
    /** @type {string[]} */
    const pieces = [];
    /** @type {Run[]} */
    const runs = [];
    let length = 0;
    /** The line has nothing yet, or a space at its end. */
    let spaced = true;
    /** @param {Text} node @param {number} from @param {string} text */
    const add = (node, from, text) => {
      if (!text) return;
      runs.push({ node, from, at: length, length: text.length });
      pieces.push(text.replaceAll("\u00a0", " "));
      length += text.length;
    };
    return {
      length: () => length,
      line() {
        if (length && pieces.at(-1) !== "\n") {
          pieces.push("\n");
          length++;
        }
        spaced = true;
      },
      /** @param {Text} node @param {boolean} asItIs */
      text(node, asItIs) {
        const { data } = node;
        if (asItIs) {
          add(node, 0, data);
          spaced = false;
          return;
        }
        let from = spaced ? /^[ \t\r\n\f]*/.exec(data)?.[0].length ?? 0 : 0;
        if (from === data.length) return;
        const spaces = /[ \t\r\n\f]{2,}|[\t\r\n\f]/g;
        spaces.lastIndex = from;
        for (let m = spaces.exec(data); m; m = spaces.exec(data)) {
          add(node, from, data.slice(from, m.index));
          add(node, m.index, " ");
          from = m.index + m[0].length;
        }
        add(node, from, data.slice(from));
        spaced = /[ \t\r\n\f]$/.test(data);
      },
      /** @returns {Read} */
      done: () => ({ text: pieces.join(""), runs }),
    };
  }

  /** Read for a screen reader and drawn nowhere, as Tailwind's sr-only is. @param {Element} el @param {CSSStyleDeclaration} style */
  function tiny(el, style) {
    if (style.overflow !== "hidden" || (style.position !== "absolute" && style.position !== "fixed")) return false;
    const { width, height } = el.getBoundingClientRect();
    return width <= 1 && height <= 1;
  }

  /**
   * Reads what is drawn in an element, through open shadow roots, in steps. Where a list says its
   * own items, `onBox` hears of it in place of what is drawn. Without `onBox` it is inside one.
   * @param {Element} root @param {(root: ShadowRoot) => void} onShadow
   * @param {{has: (el: Element) => boolean, found: (el: Element, read: Read) => void}} [onBox]
   * @returns {Generator<undefined, {read: Read, cut: boolean}>}
   */
  function* readDrawn(root, onShadow, onBox) {
    let out = reader();
    let nodes = 0, length = 0;
    /** @typedef {{next: ChildNode | null, rest?: Node[], block: boolean, shown: boolean, asItIs: boolean}} Level */
    /** @param {Element} el @param {CSSStyleDeclaration} style @returns {Level} */
    const enter = (el, style) => {
      const shown = style.visibility !== "hidden" && style.visibility !== "collapse" && (!!onBox || (style.userSelect || style.getPropertyValue("-webkit-user-select")) !== "none");
      const level = { block: !/^(?:inline|contents|ruby.*)$/.test(style.display), shown, asItIs: /^(?:pre(?!-line|serve-breaks)|break)/.test(style.whiteSpaceCollapse || style.whiteSpace) };
      if (el.shadowRoot) {
        onShadow(el.shadowRoot);
        return { ...level, next: el.shadowRoot.firstChild };
      }
      const given = el.localName === "slot" ? /** @type {HTMLSlotElement} */ (el).assignedNodes() : [];
      if (given.length) return { ...level, next: null, rest: [...given].reverse() };
      if (el.localName === "details" && !(/** @type {HTMLDetailsElement} */ (el).open)) return { ...level, next: null, rest: [...el.children].filter(child => child.localName === "summary").slice(0, 1) };
      return { ...level, next: el.firstChild };
    };
    const levels = [enter(root, getComputedStyle(root))];
    for (let level = levels.at(-1); level; level = levels.at(-1)) {
      const node = level.rest ? level.rest.pop() : level.next;
      if (!node) {
        if (level.block) out.line();
        levels.pop();
        continue;
      }
      if (!level.rest) level.next = node.nextSibling;
      if (++nodes > MAX_NODES || length + out.length() > MAX_TEXT) return { read: out.done(), cut: true };
      if (nodes % 64 === 0) yield;
      if (node.nodeType === Node.TEXT_NODE) {
        if (level.shown) out.text(/** @type {Text} */ (node), level.asItIs);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const el = /** @type {Element} */ (node);
      if (SILENT.has(el.localName)) continue;
      if (el.localName === "br") {
        out.line();
        continue;
      }
      const style = getComputedStyle(el);
      if (style.display === "none" || style.contentVisibility === "hidden" || tiny(el, style) || (!onBox && el.matches(BESIDE))) continue;
      if (onBox?.has(el)) {
        if (style.visibility === "hidden" || style.visibility === "collapse") continue;
        length += out.length();
        onBox.found(el, out.done());
        out = reader();
        continue;
      }
      const inside = enter(el, style);
      if (inside.block) out.line();
      levels.push(inside);
    }
    return { read: out.done(), cut: false };
  }
  /** All at once, for what is small. @template T @param {Generator<undefined, T>} steps */
  function atOnce(steps) {
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
    }
  }

  /** The part of a text that has an offset. @param {Run[]} runs @param {number} at */
  function runAt(runs, at) {
    let lo = 0, hi = runs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (runs[mid].at <= at) lo = mid;
      else hi = mid - 1;
    }
    return runs[lo];
  }
  /** Null once the page has changed under it. @param {Read} read @param {number} start @param {number} end */
  function rangeIn({ runs }, start, end) {
    const first = runAt(runs, start), last = runAt(runs, end - 1);
    const from = first.from + start - first.at, to = last.from + end - last.at;
    if (!first.node.isConnected || !last.node.isConnected || from > first.node.length || to > last.node.length) return null;
    const range = document.createRange();
    range.setStart(first.node, from);
    range.setEnd(last.node, to);
    return range;
  }
  /** Which matches of a text are painted: none on a very long line, and only so many on any. @param {string} text */
  function paints(text) {
    let from = 0, to = -1, count = 0;
    return (/** @type {number} */ at) => {
      if (at > to) {
        from = text.lastIndexOf("\n", at) + 1;
        to = text.indexOf("\n", at);
        if (to < 0) to = text.length;
        count = 0;
      }
      return to - from <= LONG_LINE && count++ < MAX_LINE_PAINTS;
    };
  }

  /** What holds an element on screen, through shadow roots and slots. @param {Element} el @returns {Element | null} */
  const above = el => el.assignedSlot ?? el.parentElement ?? (el.getRootNode() instanceof ShadowRoot ? /** @type {ShadowRoot} */ (el.getRootNode()).host : null);
  /** @param {Element | null} el @param {Element} of */
  function within(el, of) {
    for (let at = el; at; at = above(at)) if (at === of) return true;
    return false;
  }
  function focused() {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
  }
  /** Whether something, such as a header that stays at the top, is drawn over a point. @param {Element} of @param {number} x @param {number} y */
  function covered(of, x, y) {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return !!hit && !within(hit, of) && !within(of, hit);
  }

  /**
   * Scrolls whatever scrolls around a match until it is in view: a third down if it was not, and
   * sideways as little as needed. True if it had to.
   * @param {Element} el @param {() => DOMRect} place @param {boolean} clear also when it is under something
   */
  function scrollTo(el, place, clear) {
    let moved = false;
    const page = document.scrollingElement ?? document.documentElement;
    /** @param {Element} box */
    const into = box => {
      const own = box === page;
      const style = getComputedStyle(box);
      const { left, top } = own ? { left: 0, top: 0 } : box.getBoundingClientRect();
      const rect = place();
      const down = box.scrollHeight > box.clientHeight && (own || /auto|scroll|overlay/.test(style.overflowY));
      const across = box.scrollWidth > box.clientWidth && (own || /auto|scroll|overlay/.test(style.overflowX));
      const { scrollTop, scrollLeft } = box;
      const height = Math.min(rect.height, box.clientHeight);
      if (down && (rect.top < top - 1 || rect.top + height > top + box.clientHeight + 1 || (clear && covered(el, rect.left + rect.width / 2, rect.top + rect.height / 2)))) box.scrollTo({ top: scrollTop + rect.top - top - box.clientHeight / 3, behavior: "instant" });
      const pad = Math.min(24, box.clientWidth / 8);
      // A column that stays at the left takes its width from what is in view, which the page says as for any scrolling.
      const start = left + (parseFloat(style.scrollPaddingLeft) || 0);
      if (across && (rect.left < start || rect.right > left + box.clientWidth - pad) && rect.left !== start + pad) box.scrollTo({ left: scrollLeft + (rect.width < box.clientWidth / 2 ? rect.left - left - box.clientWidth / 2 : rect.left - start - pad), behavior: "instant" });
      moved ||= Math.abs(box.scrollTop - scrollTop) >= 1 || Math.abs(box.scrollLeft - scrollLeft) >= 1;
    };
    for (let at = /** @type {Element | null} */ (el); at && at !== page && at !== document.documentElement; at = above(at)) into(at);
    into(page);
    return moved;
  }

  /**
   * @param {{send: (type: string, fields: object) => void, chord: (e: KeyboardEvent) => void, nextTask: (run: () => void) => void}} page
   */
  function pageFind({ send, chord, nextTask }) {
    /** @type {Map<Element, FindItems>} */
    const boxes = new Map();
    /** The app's keys for it. @type {Key[]} */
    let keys = [];
    /** What the shell asked last, while the bar is open. @type {{id: number, query: string} | null} */
    let asked = null;
    /** What was read of the page, and whether that was all. @type {{parts: Part[], cut: boolean} | null} */
    let page = null;
    /** @type {(Match | undefined)[]} */
    let matches = [];
    /** What they were found in. @type {(Part | undefined)[]} */
    let searchedIn = [];
    let capped = false;
    let index = -1;
    /** The current match, or the last there was. @type {Place | null} */
    let place = null;
    /** Steps that were asked for before there were matches. */
    let steps = 0;
    let searched = false;
    let told = "";

    /** The lists are the page's own code. @template T @param {() => T} run @param {T} otherwise */
    function ask(run, otherwise) {
      try { return run(); } catch (err) { window.reportError(err); return otherwise; }
    }

    // ---- Work in slices: a new one of a kind ends the one before.
    /** @param {{turn: number}} kind @param {() => Generator<undefined, void>} begin */
    function work(kind, begin) {
      const mine = ++kind.turn;
      const work = begin();
      const go = () => {
        const until = performance.now() + SLICE_MS;
        while (mine === kind.turn) {
          if (work.next().done) return;
          if (performance.now() >= until) { nextTask(go); return; }
        }
      };
      go();
    }
    const reading = { turn: 0, on: false }, searching = { turn: 0 };

    // ---- What the page has.
    let stale = false;
    let cost = 0;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let rest;
    function changed() {
      if (!asked) return;
      stale = true;
      if (rest !== undefined || reading.on) return;
      rest = setTimeout(() => { rest = undefined; readPage(); }, Math.max(REST_MS, REST_TIMES * cost));
    }
    function readPage() {
      if (!asked || reading.on) return;
      reading.on = true;
      stale = false;
      const began = performance.now();
      work(reading, function* () {
        /** @type {Part[]} */
        const parts = [];
        const body = document.querySelector("body");
        const all = body && (yield* readDrawn(body, watchRoot, {
          has: el => boxes.has(el),
          found(box, read) {
            const items = /** @type {FindItems} */ (boxes.get(box));
            const texts = /** @type {unknown} */ (ask(() => items.texts(), []));
            parts.push({ read }, { box, items, texts: Array.isArray(texts) ? texts : [] });
          },
        }));
        if (all) parts.push({ read: all.read });
        page = { parts, cut: !!all?.cut };
        reading.on = false;
        cost = performance.now() - began;
        // Until the reader has had a match, the first one is brought out, also one that a list has
        // not drawn: as when the bar opens on an earlier query, or the page draws its text late.
        search(place ? "page" : "query");
        if (stale) changed();
      });
    }

    // ---- Matches.
    /** @param {Part[]} parts @param {string} query @returns {Generator<undefined, {found: Match[], more: boolean}>} */
    function* matchesOf(parts, query) {
      const { starts, length } = matcher(query);
      /** @type {Match[]} */
      const found = [];
      for (const [part, at] of parts.entries()) {
        const texts = at.read ? [at.read.text] : at.texts;
        for (let i = 0; i < texts.length; i++) {
          if (i % 256 === 0) yield;
          const text = texts[i];
          if (typeof text !== "string") continue;
          if (at.read) at.read.lower ??= fold(text);
          for (const [nth, start] of starts(text, at.read?.lower).entries()) {
            if (found.length === MAX_MATCHES) return { found, more: true };
            found.push({ part, item: at.read ? -1 : i, nth, start, end: start + length });
          }
        }
      }
      return { found, more: false };
    }
    /** @param {Match} a @param {{part: number, item: number, start: number}} b */
    const before = (a, b) => a.part - b.part || a.item - b.item || a.start - b.start;
    /** Where a place is in what was read now; null when what it was in is gone. @param {Part[]} parts @param {Place} at */
    function positionOf(parts, { node, item, start, text }) {
      for (const [part, { read, box, texts }] of parts.entries()) {
        if (box) {
          if (box !== node) continue;
          // Its item may have moved, as when a list got new ones above it.
          const all = Math.max(item, texts.length - item);
          for (let by = 0; by <= all; by++) {
            if (texts[item + by] === text) return { part, item: item + by, start };
            if (texts[item - by] === text) return { part, item: item - by, start };
          }
          return { part, item, start };
        }
        const run = read.runs.find(one => one.node === node && one.from <= start && start <= one.from + one.length);
        if (run) return { part, item: -1, start: run.at + start - run.from };
      }
      return null;
    }
    /** @param {Match | undefined} match @returns {Place | null} */
    function placeOf(match) {
      const at = match && searchedIn[match.part];
      if (!at) return null;
      if (at.box) return { node: at.box, item: match.item, start: match.start, text: at.texts[match.item] };
      const run = runAt(at.read.runs, match.start);
      return { node: run.node, item: -1, start: run.from + match.start - run.at };
    }
    /** An item's element, if it is drawn. @param {FindItems} items @param {number} item */
    function elementOf(items, item) {
      const el = /** @type {unknown} */ (ask(() => items.element(item), null));
      return el instanceof Element && el.isConnected ? el : null;
    }
    /** The first item of a list that is in view. @param {{box: Element, items: FindItems, texts: readonly unknown[]}} list @returns {Generator<undefined, number>} */
    function* topItem({ box, items, texts }) {
      const top = Math.max(0, box.getBoundingClientRect().top);
      // Those that are drawn are next to each other, and a very long list draws more than a few.
      const stride = Math.ceil(texts.length / 8192);
      for (let i = 0; i < texts.length; i += stride) {
        if (i % (stride * 32) === 0) yield;
        if (!elementOf(items, i)) continue;
        for (let at = Math.max(0, i - stride + 1); at < texts.length; at++) {
          const el = elementOf(items, at);
          if (el && el.getBoundingClientRect().bottom > top + 1) return at;
          if (!el && at > i) return at;
          if (at % 64 === 0) yield;
        }
      }
      return 0;
    }
    /** The first match from the top of what is in view on. @param {Part[]} parts @param {Match[]} found @returns {Generator<undefined, number>} */
    function* fromTop(parts, found) {
      /** @type {Map<number, number>} */
      const tops = new Map();
      for (const [i, match] of found.entries()) {
        if (i % 32 === 0) yield;
        const at = parts[match.part];
        if (at.box) {
          if (at.box.getBoundingClientRect().bottom <= 0) continue;
          let top = tops.get(match.part);
          if (top === undefined) tops.set(match.part, top = yield* topItem(at));
          if (match.item >= top) return i;
        } else {
          const range = rangeIn(at.read, match.start, match.end);
          if (range && range.getBoundingClientRect().bottom > 0) return i;
        }
      }
      return 0;
    }
    /** `keep`: the match that was current, and the reader's place. @param {"query" | "page" | "keep"} why */
    function search(why) {
      if (!asked || !page) return;
      const { query } = asked;
      const { parts, cut } = page;
      work(searching, function* () {
        const { found, more } = yield* matchesOf(parts, query);
        const was = place && positionOf(parts, place);
        const next = was ? found.findIndex(match => before(match, was) >= 0) : -1;
        const now = !found.length ? -1
          // The one it had is gone: the last before it, unless the reader goes on from there.
          : was ? next >= 0 ? next : why === "query" ? 0 : found.length - 1
          : yield* fromTop(parts, found);
        matches = found;
        searchedIn = parts;
        capped = more || cut;
        searched = query !== "";
        index = now;
        if (now >= 0) place = placeOf(found[now]);
        drawnMarks = null;
        const skipped = steps;
        steps = 0;
        if (skipped && found.length) step(skipped);
        else if (why === "query" && now >= 0) bring();
        else paint();
        tell();
      });
    }
    /** @param {number} by */
    function step(by) {
      const n = matches.length;
      if (!n) return;
      index = (((index < 0 && by < 0 ? 0 : index) + by) % n + n) % n;
      place = placeOf(matches[index]);
      drawnMarks = null;
      bring();
    }
    function tell() {
      if (!asked) return;
      const found = { id: asked.id, index, total: matches.length, capped };
      const says = JSON.stringify(found);
      if (says === told) return;
      told = says;
      send("found", found);
    }

    // ---- The current match on screen.
    /** What is drawn of a match, and whether it can have a mark. @param {Match} match @returns {{el: Element, range: Range | null, paint: boolean} | null} */
    function drawn(match) {
      const at = searchedIn[match.part];
      if (!at) return null;
      if (!at.box) {
        const range = rangeIn(at.read, match.start, match.end);
        const el = range?.startContainer.parentElement;
        return range && el ? { el, range, paint: paints(at.read.text)(match.start) } : null;
      }
      const el = elementOf(at.items, match.item);
      if (!el) return null;
      const found = rangesIn(el);
      return { el, range: null, paint: false, ...found[Math.min(match.nth, found.length - 1)] };
    }
    /** Where the query is in what an element draws. @param {Element} el */
    function rangesIn(el) {
      if (!asked) return [];
      const { read } = atOnce(readDrawn(el, watchRoot));
      const { starts, length } = matcher(asked.query);
      const painted = paints(read.text);
      return starts(read.text).flatMap(start => {
        const paint = painted(start);
        const range = rangeIn(read, start, start + length);
        return range ? { range, paint } : [];
      });
    }
    let bringing = 0;
    function stay() { cancelAnimationFrame(bringing); bringing = 0; }
    /** Has the current match drawn and scrolls to it, until it holds still: rows take their height as they are drawn. */
    function bring() {
      stay();
      if (!matches[index]) return;
      const until = performance.now() + REVEAL_MS;
      let still = 0;
      let shown = false;
      let called = false;
      let uncover = true;
      const look = () => {
        bringing = 0;
        // The page may have been read again meanwhile.
        const match = matches[index];
        const at = match && searchedIn[match.part];
        if (!at) return;
        const now = drawn(match);
        if (now) {
          if (scrollTo(now.el, () => (now.range ?? now.el).getBoundingClientRect(), uncover)) {
            still = 0;
            uncover = false;
          } else still++;
        } else if (at.box && !called) {
          called = true;
          ask(() => { at.items.reveal(match.item); }, undefined);
        }
        if (now && !shown) paint();
        shown = !!now;
        if (still < STILL && performance.now() < until) bringing = requestAnimationFrame(look);
      };
      paint();
      look();
    }

    // ---- Marks.
    /** Of the drawn text: they go with it, so they are made once for each search and step. @type {Range[] | null} */
    let drawnMarks = null;
    const registry = /** @type {{CSS?: {highlights?: HighlightRegistry}}} */ (globalThis).CSS?.highlights;
    const marks = !!registry && typeof Highlight === "function";
    /** @type {CSSStyleSheet | undefined} */
    let sheet;
    /** @type {Set<Document | ShadowRoot>} */
    const styled = new Set();
    /** A highlight's rule holds in its own tree only. @param {Range[]} ranges */
    function style(ranges) {
      for (const range of ranges) {
        const root = /** @type {Document | ShadowRoot} */ (range.startContainer.getRootNode());
        if (!("adoptedStyleSheets" in root)) continue;
        if (!sheet) {
          sheet = new CSSStyleSheet();
          sheet.replaceSync(CSS_TEXT);
        }
        if (root.adoptedStyleSheets.includes(sheet)) continue;
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
        styled.add(root);
      }
    }
    /** @param {string} name @param {Range[]} ranges @param {number} priority */
    function mark(name, ranges, priority) {
      if (!ranges.length) {
        registry?.delete(name);
        return;
      }
      style(ranges);
      const highlight = new Highlight(...ranges);
      highlight.priority = priority;
      registry?.set(name, highlight);
    }
    let painting = 0, paintCost = 0;
    function marksOfDrawn() {
      const from = Math.max(0, Math.min(index - MAX_PAINTS / 2, matches.length - MAX_PAINTS));
      /** @type {Range[]} */
      const ranges = [];
      let part = -1;
      let painted = paints("");
      for (const match of matches.slice(from, from + MAX_PAINTS)) {
        const read = match && searchedIn[match.part]?.read;
        if (!read) continue;
        if (match.part !== part) painted = paints(read.text);
        part = match.part;
        const range = painted(match.start) && rangeIn(read, match.start, match.end);
        if (range) ranges.push(range);
      }
      return ranges;
    }
    function paint() {
      cancelAnimationFrame(painting);
      painting = 0;
      if (!marks || !asked) return;
      const began = performance.now();
      const current = matches[index];
      if (!current) {
        mark(ALL, [], 0);
        mark(CURRENT, [], 1);
        return;
      }
      drawnMarks ??= marksOfDrawn();
      const lists = new Set(matches.map(match => match?.part));
      const all = [...drawnMarks, ...searchedIn.flatMap((at, part) => at?.box && lists.has(part) ? rangesIn(at.box).filter(({ paint }) => paint).slice(0, MAX_PAINTS).map(({ range }) => range) : [])];
      const now = drawn(current);
      mark(ALL, all, 0);
      mark(CURRENT, now?.range && now.paint ? [now.range] : [], 1);
      paintCost = performance.now() - began;
    }

    // ---- The page while it changes.
    /** @type {Set<Node>} */
    const watched = new Set();
    /** @type {MutationObserver | undefined} */
    let observer;
    /** @param {Node} root */
    function watchRoot(root) {
      if (!observer || watched.has(root)) return;
      watched.add(root);
      observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open"] });
    }
    const interrupt = (/** @type {Event} */ e) => { if (e.isTrusted) stay(); };
    const ACTS = ["wheel", "touchstart", "pointerdown", "keydown"];
    function begin() {
      observer = new MutationObserver(records => {
        // Rows that a list draws anew are marked before they are seen, unless that holds up the page.
        if (searchedIn.some(at => at?.box) && records.some(({ type }) => type !== "attributes")) {
          if (paintCost < SLICE_MS) paint();
          else painting ||= requestAnimationFrame(paint);
        }
        changed();
      });
      watchRoot(document.documentElement);
      for (const type of ACTS) addEventListener(type, interrupt, { passive: true, capture: true });
    }
    /** @param {boolean} select puts the reader on the match */
    function end(select) {
      if (!asked) return;
      const current = matches[index];
      const now = select && current ? drawn(current) : null;
      stay();
      cancelAnimationFrame(painting);
      painting = 0;
      clearTimeout(rest);
      rest = undefined;
      reading.turn++;
      reading.on = false;
      searching.turn++;
      observer?.disconnect();
      observer = undefined;
      watched.clear();
      for (const type of ACTS) removeEventListener(type, interrupt, { capture: true });
      asked = page = place = drawnMarks = null;
      matches = [];
      searchedIn = [];
      index = -1;
      steps = 0;
      searched = false;
      told = "";
      if (marks) {
        registry.delete(ALL);
        registry.delete(CURRENT);
      }
      for (const root of styled) root.adoptedStyleSheets = root.adoptedStyleSheets.filter(one => one !== sheet);
      styled.clear();
      if (!now) return;
      const active = focused();
      // The caret of a field that the reader was writing in stays there.
      if (active?.matches(EDITABLE)) return;
      if (!active || active.localName === "body") {
        /** @type {Element | null} */
        let box = now.el;
        while (box && !box.matches("[tabindex]")) box = above(box);
        if (box instanceof HTMLElement) box.focus({ preventScroll: true });
      }
      const { range } = now;
      if (range) getSelection()?.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
    }

    // The app's, before the page hears of it: this is the first listener that the window has.
    addEventListener("keydown", e => {
      if (!e.isTrusted || e.isComposing) return;
      const key = keys.find(key => e.metaKey === key.meta && e.ctrlKey === key.ctrl && e.altKey === key.alt && e.shiftKey === key.shift &&
        (key.codes.length ? key.codes.includes(e.code) : e.key.toLowerCase() === key.key));
      if (!key) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      chord(e);
    }, true);

    return {
      /** @param {Element} box @param {FindItems} items */
      onFind(box, items) {
        if (!(box instanceof Element) || [items.texts, items.element, items.reveal].some(fn => typeof fn !== "function")) throw new TypeError("onFind(element, { texts, element, reveal }): the element that holds the items, and three functions");
        boxes.set(box, items);
        changed();
        return () => {
          if (boxes.get(box) !== items) return;
          boxes.delete(box);
          changed();
        };
      },
      /** @param {{type: string, keys?: Key[], id?: number, query?: string, step?: number, select?: boolean}} msg */
      receive({ type, keys: given = [], id = 0, query = "", step: by = 0, select = false }) {
        if (type === "cf:view:findKeys") keys = given;
        else if (type === "cf:view:findEnd") end(select);
        else if (type === "cf:view:find") {
          const first = !asked;
          const other = asked?.id !== id;
          asked = { id, query };
          if (first) {
            begin();
            readPage();
          } else if (other) search("query");
          // One that comes before the matches are there counts from the first of them.
          if (by && !other && searched) { step(by); tell(); } else steps += by;
        }
      },
    };
  }
  /** @type {{__cfFind?: typeof pageFind}} */ (/** @type {unknown} */ (window)).__cfFind = pageFind;
})();
