import { create } from "zustand";
import { example } from "./fixture";
import { active, advance, decision, startFocus, type Model } from "./model";
import { publish } from "./adapter";

export type View = "thread" | "work" | "needs" | "notebook" | "settled" | "design" | "legacy";
export interface Page {
  view: View;
  id: string;
}
export type Action =
  | "promote"
  | "demote"
  | "adopt"
  | "release"
  | "new"
  | "newEmber"
  | "rename"
  | "answer"
  | "revise"
  | "handoff"
  | "review"
  | "transfer"
  | "settle"
  | "reset"
  | "palette"
  | "activity"
  | "brief"
  | "ask"
  | "send"
  | "about"
  | "upgrade"
  | "proposal"
  | "task"
  | "follow"
  | "newFocus";
export interface Modal {
  action: Action;
  id: string;
  target: string;
}
export type Theme = "dark" | "light";
export interface Edit {
  body: string;
  status: "Accepted" | "Proposed";
  note: string;
  at: string;
}
export type Edits = Record<string, Edit[]>;
export interface Addition {
  id: string;
  title: string;
  original: Edit;
}
interface Saved {
  model: Model;
  page: Page;
  drafts: Record<string, string>;
  edits: Edits;
  additions: Addition[];
  theme: Theme;
}
interface Screen extends Saved {
  past: Page[];
  future: Page[];
  modal: Modal | null;
  collapsed: boolean;
  drawer: boolean;
  folded: boolean;
  message: string;
  saved: boolean;
}

const initial: Page = { view: "thread", id: "workspace" };
const snap = JSON.parse(document.getElementById("snapshot")!.textContent || "null");
const key = "cf.forge.v1." + (snap?.key ?? "demo");
let storageAvailable = true;
function restore(): Saved {
  const defaults: Saved = { model: example(), page: initial, drafts: {}, edits: {}, additions: [], theme: "dark" };
  try {
    return { ...defaults, ...(JSON.parse(localStorage.getItem(key) || "null") ?? snap?.saved) };
  } catch {
    storageAvailable = false;
    return { ...defaults, ...snap?.saved };
  }
}
function portable({ model, page, drafts, edits, additions, theme }: Screen): Saved {
  return { model, page, drafts, edits, additions, theme };
}
export const useDemo = create<Screen>(() => ({
  ...restore(),
  past: [],
  future: [],
  modal: null,
  collapsed: false,
  drawer: false,
  folded: false,
  message: "",
  saved: storageAvailable,
}));
export const get = useDemo.getState;
export const set = useDemo.setState;
export const small = () => matchMedia("(max-width: 639px)").matches;
export function sheet(action: Action, id = get().page.id, target = "") {
  set({ modal: { action, id, target }, drawer: false, message: "" });
}
export const close = () => set({ modal: null });
let toast: number;
export function tell(message: string) {
  clearTimeout(toast);
  set({ message });
  toast = window.setTimeout(() => set({ message: "" }), 3600);
}
function projection({ model, page }: Screen) {
  const t = model.threads.find((t) => t.id === page.id);
  const shown = (page.view === "thread" && t?.role === "ember" && !t.settled) || page.view === "legacy";
  publish(model, shown ? page.id : "");
}
projection(get());
useDemo.subscribe((s, before) => {
  if (s.model !== before.model || s.page !== before.page) projection(s);
  if (
    s.model === before.model &&
    s.page === before.page &&
    s.drafts === before.drafts &&
    s.edits === before.edits &&
    s.additions === before.additions &&
    s.theme === before.theme
  )
    return;
  try {
    localStorage.setItem(key, JSON.stringify(portable(s)));
  } catch {
    if (s.saved) set({ saved: false });
  }
});

export function go(view: View, id = "") {
  const { page, past } = get();
  const same = page.view === view && page.id === id;
  set({ page: { view, id }, modal: null, drawer: false, past: same ? past : [...past, page].slice(-64), future: [] });
}
export const open = (id: string) => go("thread", id);
export function travel(back: boolean) {
  const { page, past, future } = get();
  const dest = (back ? past : future).at(-1);
  if (!dest) return;
  set({
    page: dest,
    modal: null,
    drawer: false,
    past: back ? past.slice(0, -1) : [...past, page],
    future: back ? [...future, page] : future.slice(0, -1),
  });
}
window.addEventListener("forge-open", (e) => open((e as CustomEvent<string>).detail));

// Capture geometry before a move. Animate the new row itself, even between two lists.
// An interrupted animation starts its replacement at the current painted position.
export function change(edit: (m: Model) => void, moving = "") {
  const m = structuredClone(get().model);
  edit(m);
  const old = new Map<string, DOMRect>();
  if (moving)
    for (const row of document.querySelectorAll<HTMLElement>("[data-move]")) {
      old.set(row.dataset.move!, row.getBoundingClientRect());
    }
  set({ model: m, modal: null, ...(moving ? { folded: false } : {}) });
  if (old.size && !matchMedia("(prefers-reduced-motion: reduce)").matches)
    requestAnimationFrame(() => {
      for (const row of document.querySelectorAll<HTMLElement>("[data-move]")) {
        const from = old.get(row.dataset.move!);
        if (!from) continue;
        const to = row.getBoundingClientRect();
        const y = from.top - to.top;
        if (Math.abs(y) < 1) continue;
        const lead = moving === row.dataset.move;
        const turn = lead
          ? {
              background: "var(--cf-surface-overlay)",
              boxShadow: "0 4px 14px var(--cf-scrim), inset 0 0 0 1px var(--cf-border-strong)",
              zIndex: 4,
            }
          : {};
        row.animate(
          [
            { transform: "translateY(" + y + "px)", ...turn },
            { transform: "translateY(0)", ...turn },
          ],
          { duration: lead ? 550 : 350, easing: "cubic-bezier(.22,.7,.25,1)" },
        );
      }
    });
}
export function draft(id: string, text: string) {
  set({ drafts: { ...get().drafts, [id]: text } });
}
export function focus(id: string) {
  let f = "";
  change((m) => {
    f = startFocus(m, decision(m, id)).id;
  });
  open(f);
}
export function nextResults(owner?: string) {
  change((m) => advance(m, owner));
  go("needs", owner);
  tell("Sample results arrived. Blocked and paused tasks stayed put.");
}
export function reset() {
  set({
    model: example(),
    page: initial,
    past: [],
    future: [],
    drafts: {},
    modal: null,
    drawer: false,
    collapsed: false,
    folded: false,
    message: "",
  });
}
export function mainThread() {
  const { model, page } = get();
  return active(model).find((t) => t.id === page.id) ?? active(model)[0];
}

export function download(name: string, contents: string, type = "text/markdown") {
  const url = URL.createObjectURL(new Blob([contents], { type: type + ";charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function saveCopy() {
  const data = JSON.stringify({ key: String(Date.now()), saved: portable(get()) }).replaceAll("<", "\\u003c");
  const part = (id: string) => document.getElementById(id)!.outerHTML;
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Forge · Code Foundry</title>' +
    part("styles") +
    '</head><body><div id="root"></div>' +
    part("reference") +
    '<script id="snapshot" type="application/json">' +
    data +
    "</script>" +
    part("bundle") +
    "</body></html>";
  download("Forge reference.html", html, "text/html");
}
