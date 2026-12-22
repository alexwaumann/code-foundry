import { create } from "zustand";
import { isPageVisible, onVisibilityChange } from "@/api/stream";
import { EMBER_ENABLED, emberThreadOf } from "@/stores/ember";
import { useSettingsStore } from "@/stores/settings";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { selectionIsEmber } from "@/surfaces/emberTarget";
import { SparkCrew } from "../rig/crew";
import { EmberRig } from "../rig/rig";
import { onFrame } from "../rig/stage";
import type { Spot } from "./flight";
import type { Now, Place } from "./places";
import { Roamer, type Whereabouts } from "./roamer";
import { Trail } from "./trail";

/** The window's one Ember. Every place draws this rig, one at a time. */
export const emberRig = new EmberRig();
/** Its threads' sparks, which go where it goes. */
export const emberCrew = new SparkCrew();

const useWhereabouts = create<Whereabouts>()(() => ({ here: null, air: false, near: null, inChat: false }));

/** Whether Ember lives in this place now. */
export const useEmberHere = (id: string) => useWhereabouts((s) => s.here === id);
/** Whether it is coming down there this moment. */
export const useEmberNear = (id: string) => useWhereabouts((s) => s.near === id);
export const useEmberInAir = () => useWhereabouts((s) => s.air);
/** Whether Ember is in its chat, or on its way there. */
export const useEmberInChat = () => useWhereabouts((s) => s.inChat);

/** What it flies on: a layer over the window, the flame's box, the point its feet are at and the trail. */
interface Layer { el: HTMLElement; body: HTMLElement; feet: HTMLElement; trail: SVGSVGElement }
let layer: Layer | null = null;
const trail = new Trail();

function now(): Now {
  const threads = useThreadsStore.getState();
  const on = useSettingsStore.getState().snapshot?.values[EMBER_ENABLED] === "true" && emberThreadOf(threads) !== "";
  return { on, chat: selectionIsEmber(useUiStore.getState().selection, threads, on) };
}

/** Whether any of a box shows: its ancestors may have scrolled or folded it away. */
function inSight(el: HTMLElement, box: DOMRect): boolean {
  if (!box.width || !box.height) return false;
  let left = 0;
  let top = 0;
  let right = window.innerWidth;
  let bottom = window.innerHeight;
  for (let up = el.parentElement; up; up = up.parentElement) {
    if (getComputedStyle(up).overflow === "visible") continue;
    const clip = up.getBoundingClientRect();
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  return x > left && x < right && y > top && y < bottom;
}

/** Where a place is on the layer, in the layer's own pixels whatever the zoom. */
function spot({ el }: Place): Spot | null {
  if (!layer) return null;
  const box = el.getBoundingClientRect();
  if (!inSight(el, box)) return null;
  const own = layer.el.getBoundingClientRect();
  const zoom = own.width / layer.el.offsetWidth || 1;
  return { x: (box.left + box.width / 2 - own.left) / zoom, y: (box.bottom - own.top) / zoom, w: box.width / zoom };
}

const roamer = new Roamer({
  rig: emberRig,
  now,
  spot,
  // The box is as big as the art's own units, so nothing is laid out for a frame.
  draw: ({ x, y, w }) => {
    // The feet are 65 of the art's 72 units down.
    const feet = { x, y: y - w * 7 / 64 };
    emberCrew.carry(feet, w);
    if (!layer) return;
    layer.body.style.transform = `translate(${String(x - w / 2)}px, ${String(y - w * 9 / 8)}px) scale(${String(w / 64)})`;
    layer.feet.style.transform = `translate(${String(feet.x)}px, ${String(feet.y)}px)`;
  },
  trail: (dt, flight) => trail.step(dt, flight, layer?.trail ?? null),
  show: (next) => {
    const s = useWhereabouts.getState();
    if (next.air) emberCrew.lift();
    else if (!next.here) emberCrew.away();
    if (s.here !== next.here || s.air !== next.air || s.near !== next.near || s.inChat !== next.inChat) useWhereabouts.setState(next);
  },
  run: onFrame,
  visible: isPageVisible,
});

/** The stores Ember follows, for as long as there is a place for it. */
let stop: (() => void) | null = null;
let held = 0;
function follow() {
  let was = now();
  const check = () => {
    const is = now();
    if (is.on === was.on && is.chat === was.chat) return;
    was = is;
    roamer.settle();
  };
  const stops = [
    useUiStore.subscribe((s, before) => { if (s.selection !== before.selection) check(); }),
    useThreadsStore.subscribe((s, before) => { if (s.owned !== before.owned || s.byId !== before.byId) check(); }),
    useSettingsStore.subscribe(check),
    onVisibilityChange((visible) => { if (!visible) roamer.hide(); }),
  ];
  return () => { for (const release of stops) release(); };
}

/** A place Ember can live in is on the page, until released. */
export function enterPlace(place: Place): () => void {
  stop ??= follow();
  held++;
  roamer.enter(place);
  return () => {
    roamer.leave(place.id);
    if (--held > 0) return;
    stop?.();
    stop = null;
  };
}

export const focusPlace = (id: string, focused: boolean) => { roamer.focus(id, focused); };

/** The layer Ember flies on. Without one it turns up in its places and never flies. */
export function enterLayer(next: Layer): () => void {
  layer = next;
  return () => { if (layer === next) layer = null; };
}
