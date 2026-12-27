import { create } from "zustand";
import { isPageVisible, onVisibilityChange } from "@/api/stream";
import { EMBER_ENABLED, emberThreadOf } from "@/ember/stores/ember";
import { useSettingsStore } from "@/stores/settings";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { selectionIsEmber } from "@/ember/surfaces/emberTarget";
import { SparkCrew } from "../rig/crew";
import { EmberRig } from "../rig/rig";
import { onFrame } from "../rig/stage";
import type { Spot } from "./flight";
import type { Draft } from "@/stores/compose";
import { toward } from "../rig/pose";
import { caretIn, composerOf, isClear, overComposer } from "./desk";
import { morselText, type Plate } from "./morsel";
import type { Now, Place } from "./places";
import { Roamer, type Whereabouts } from "./roamer";
import { Trail } from "./trail";
import { Typing } from "./typing";

/** The window's one Ember. Every place draws this rig, one at a time. */
export const emberRig = new EmberRig();
/** Its threads' sparks, which go where it goes. */
export const emberCrew = new SparkCrew();

const useWhereabouts = create<Whereabouts>()(() => ({ here: null, air: false, near: null, inChat: false, out: null, busy: false }));

/** Whether Ember lives in this place now. */
export const useEmberHere = (id: string) => useWhereabouts((s) => s.here === id);
/** Whether it is coming down there this moment. */
export const useEmberNear = (id: string) => useWhereabouts((s) => s.near === id);
export const useEmberInAir = () => useWhereabouts((s) => s.air);
/** Whether it has left this header for a moment, for the composer below. */
export const useEmberOut = (id: string) => useWhereabouts((s) => s.out === id);
/** Whether its sparks have stayed behind in a header. */
export const useSparksApart = () => useWhereabouts((s) => s.out !== null);
/** Whether its sparks are in the air with it. Those it left in the header stay there. */
export const useSparksInAir = () => useWhereabouts((s) => s.air && !s.out);
/** Whether Ember is in its chat, or on its way there. */
export const useEmberInChat = () => useWhereabouts((s) => s.inChat);

/** What it flies on: a layer over the window, the flame's box, the point its feet are at and the trail. */
interface Layer { el: HTMLElement; body: HTMLElement; feet: HTMLElement; trail: SVGSVGElement }
let layer: Layer | null = null;
const trail = new Trail();
const typing = new Typing();

function now(): Now {
  const threads = useThreadsStore.getState();
  const on = useSettingsStore.getState().snapshot?.values[EMBER_ENABLED] === "true" && emberThreadOf(threads) !== "";
  return { on, chat: selectionIsEmber(useUiStore.getState().selection, threads, on), typing: typing.where(performance.now()) };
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

/** A box on the layer, in the layer's own pixels whatever the zoom. */
function onLayer({ el }: Layer, box: DOMRect): Spot {
  const own = el.getBoundingClientRect();
  const zoom = own.width / el.offsetWidth || 1;
  return { x: (box.left + box.width / 2 - own.left) / zoom, y: (box.bottom - own.top) / zoom, w: box.width / zoom };
}

function spot({ el }: Place): Spot | null {
  if (!layer) return null;
  const box = el.getBoundingClientRect();
  return inSight(el, box) ? onLayer(layer, box) : null;
}

/** The composer's edge or its caret may have moved since Ember last looked. */
let stirred = false;
/** The edge it sits on, and how high the composer under it is. */
let edge: { y: number; high: number } | null = null;
/** A worker's or its own work shows on its face again this long after a key. */
const BACK_TO_WORK = 1200;

/** On the composer it goes along as that grows and shrinks, and its eyes follow the caret. */
function sit(place: Place, eating: boolean) {
  if (typing.quiet(performance.now()) > BACK_TO_WORK && emberRig.status === "working") emberRig.attend(null);
  if (!stirred) return;
  stirred = false;
  const box = place.el.getBoundingClientRect();
  const high = composerOf(place.el)?.offsetHeight ?? 0;
  // Only when its own height moves the edge, not a pane that changes size.
  const down = edge && high !== edge.high ? box.bottom - edge.y : 0;
  edge = { y: box.bottom, high };
  // A line more lifts it. When the text goes, the edge drops from under it.
  if (down > 4) emberRig.fall(down / box.width * 64);
  else if (down < -4) emberRig.kick("sq", 2);
  const caret = eating ? null : caretIn(place.el);
  emberRig.attend(caret && toward(box, caret));
}

/** A sent message as a chip, over the composer's first line. */
function plate(text: string, composer: HTMLElement): Plate | null {
  const line = composer.querySelector("[role=textbox] > *")?.getBoundingClientRect();
  if (!layer || !text || !line) return null;
  const el = document.createElement("span");
  el.className = "morsel";
  el.dataset.testid = "ember-morsel";
  el.textContent = text;
  layer.el.append(el);
  const { x, y, w } = onLayer(layer, line);
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  return {
    at: { x: x - w / 2 + width / 2, y: y - line.height * w / line.width + height / 2 - 3 },
    draw: (m) => {
      el.style.opacity = String(m.opacity);
      el.style.transform = `translate(${(m.x - width / 2).toFixed(1)}px, ${(m.y - height / 2).toFixed(1)}px) rotate(${m.turn.toFixed(1)}deg) scale(${m.scale.toFixed(3)})`;
    },
    clear: () => { el.remove(); },
  };
}

const roamer = new Roamer({
  rig: emberRig,
  now,
  spot,
  fits: ({ el }, stays) => isClear(el, el.getBoundingClientRect(), stays),
  over: ({ el }) => {
    const box = overComposer(el);
    return layer && box && onLayer(layer, box);
  },
  sit,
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
    if (next.out) emberCrew.part(next.busy);
    else if (next.air) emberCrew.lift();
    else if (!next.here) emberCrew.away();
    else emberCrew.meet();
    if (s.here !== next.here) {
      emberRig.attend(null);
      stirred = true;
      edge = null;
    }
    if (s.here !== next.here || s.air !== next.air || s.near !== next.near || s.inChat !== next.inChat || s.out !== next.out) useWhereabouts.setState(next);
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
    onVisibilityChange((visible) => {
      if (visible) return;
      typing.over();
      roamer.hide();
    }),
    // The caret moves without an edit too.
    listen("selectionchange", () => { stirred = true; }),
  ];
  return () => { for (const release of stops) release(); };
}

function listen(type: string, heard: () => void) {
  document.addEventListener(type, heard);
  return () => { document.removeEventListener(type, heard); };
}

/** The user changed the draft in the composer that this place is on. */
export function noteEdit(id: string, text: string) {
  const at = performance.now();
  const before = typing.where(at);
  typing.edit(id, text, at);
  stirred = true;
  if (typing.where(at) !== before) roamer.settle();
}

/** What was in that composer was sent. `dock` holds the composer, for an empty chat has no such place. */
export function noteSent(id: string, sent: Draft, dock: HTMLElement | null) {
  typing.over();
  stirred = true;
  const composer = dock && composerOf(dock);
  if (composer) roamer.feed(id, () => plate(morselText(sent.text, sent.attachments), composer));
  roamer.settle();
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
