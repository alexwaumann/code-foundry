// A page with only a Code on it, whose props a test sets: `show` changes some of them, and
// `edit` a number turns the editor on at that revision (null turns it off).
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { Code } from "@cf/view";

/** @typedef {import("../../../src/pagelib/Code").CodeProps} CodeProps */
/** @typedef {import("../../../src/pagelib/Code").CodeEditor} CodeEditor */

const root = createRoot(/** @type {HTMLElement} */ (document.getElementById("app")));
/** @type {Record<string, unknown>} */
let props = { name: "src/queue.ts", text: "", className: "min-h-0 flex-1" };
/** @type {number | null} */
let revision = null;
/** @type {CodeEditor | null} */
let editor = null;
/** What the editor told, the latest last. */
const page = {
  /** @type {string[]} */ changes: [],
  /** How many editors were handed over, and how many went. */
  given: 0,
  gone: 0,
  /** @param {Record<string, unknown> & { edit?: number | null }} next */
  show(next) {
    const { edit, ...rest } = next;
    if (edit !== undefined) revision = edit;
    props = { ...props, ...rest };
    const editing = revision === null ? null : {
      revision,
      /** @param {string} text */
      onChange: (text) => { page.changes.push(text); },
      /** @param {CodeEditor | null} e */
      ref: (e) => {
        editor = e;
        if (e) page.given++;
        else page.gone++;
      },
    };
    // oxlint-disable-next-line typescript/no-unsafe-argument -- the app's types do not know @cf/view.
    root.render(props.hidden ? null : h(Code, /** @type {CodeProps} */ ({ ...props, edit: editing })));
  },
  /** @param {number} [line] */
  focus(line) { editor?.focus(line); },
};
Object.assign(window, { codePage: page });
