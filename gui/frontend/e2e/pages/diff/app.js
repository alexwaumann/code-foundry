// A page with only a Diff on it, whose props a test sets: `show` changes some of them.
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { Diff } from "@cf/view";

/** @typedef {import("../../../src/pagelib/Diff").DiffProps} DiffProps */
/** @typedef {{ [Key in keyof DiffProps]?: DiffProps[Key] }} Props */

const root = createRoot(/** @type {HTMLElement} */ (document.getElementById("app")));
/** @type {Props} */
let props = {
  name: "Changes",
  onSelect: (lines) => page.selected.push(lines),
  onTop: (at) => page.tops.push(at),
  onFold: (path, folded) => page.folds.push([path, folded]),
};
/** What the diff told, the latest last. */
const page = {
  /** @type {unknown[]} */ selected: [],
  /** @type {unknown[]} */ tops: [],
  /** @type {unknown[]} */ folds: [],
  h,
  /** @param {Props} next */
  show(next) {
    props = { ...props, ...next };
    // oxlint-disable-next-line typescript/no-unsafe-argument -- the app's types do not know @cf/view.
    root.render(h(Diff, /** @type {DiffProps} */ (props)));
  },
};
Object.assign(window, { diffPage: page });
