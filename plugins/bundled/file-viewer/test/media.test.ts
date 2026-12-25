import { expect, test } from "bun:test";
import { bufferedEnd, errorOutcome, formatTime, initialPlayer, mediaDetails, player, playbackOf, playerKeyAction, toggledMute, withVolume, type PlayerKey } from "../src/media";

const key = (k: string, over: Partial<PlayerKey> = {}): PlayerKey => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, target: null, ...over });
/** A target that is inside what `selector` names when it is one of `inside`. */
const at = (...inside: string[]) => ({ closest: (selector: string) => inside.some((s) => selector.includes(s)) ? {} : null }) as unknown as EventTarget;

test("times read as a clock does, and the header gives length and frame", () => {
  expect([formatTime(7), formatTime(272), formatTime(3723), formatTime(Number.NaN), formatTime(Infinity)]).toEqual(["0:07", "4:32", "1:02:03", "--:--", "--:--"]);
  expect(mediaDetails({ duration: 42.4, width: 1440, height: 900 })).toBe("0:42 · 1440 × 900");
  expect(mediaDetails({ duration: Infinity, width: 0, height: 0 })).toBe("");
});

test("volume, mute and speed: what was saved, raising unmutes, unmuting at 0 is heard", () => {
  expect(playbackOf({ volume: 3, muted: "yes", rate: 7 })).toEqual({ volume: 1, muted: false, rate: 1 });
  expect(playbackOf(null)).toEqual({ volume: 1, muted: false, rate: 1 });
  expect(withVolume({ volume: 0.5, muted: true, rate: 1 }, 0.6)).toEqual({ volume: 0.6, muted: false, rate: 1 });
  expect(withVolume({ volume: 0.5, muted: true, rate: 1 }, 0)).toEqual({ volume: 0, muted: true, rate: 1 });
  expect(toggledMute({ volume: 0, muted: false, rate: 1 })).toEqual({ volume: 0.5, muted: false, rate: 1 });
  expect(toggledMute({ volume: 0.8, muted: false, rate: 1 }).muted).toBe(true);
});

test("an error: a new address that fails is the file's, an old one is asked for again", () => {
  expect(errorOutcome(true, 1)).toBe("ignore");
  expect(errorOutcome(true, 4)).toBe("unplayable");
  expect(errorOutcome(true, 3)).toBe("unplayable");
  expect(errorOutcome(true, 2)).toBe("failed");
  expect(errorOutcome(false, 4)).toBe("again");
  const ready = player(player(initialPlayer, { type: "source" }), { type: "meta", facts: { duration: 10, width: 0, height: 0 } });
  expect(ready.fresh).toBe(false);
  expect(player(ready, { type: "source" }).facts).toEqual(ready.facts);
});

test("the scrubber holds the drag, and buffered counts only the stretch at the playhead", () => {
  const dragged = player({ ...initialPlayer, time: 3 }, { type: "scrub", value: 8 });
  expect(player(dragged, { type: "time", time: 3.2, ranges: [] }).scrub).toBe(8);
  expect(player(dragged, { type: "scrubEnd" })).toMatchObject({ time: 8, scrub: null });
  expect(bufferedEnd([{ start: 0, end: 4 }, { start: 20, end: 30 }], 3)).toBe(4);
  expect(bufferedEnd([{ start: 20, end: 30 }], 3)).toBe(3);
});

test("the player's keys, and what it leaves", () => {
  expect([" ", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "m", "f", "k", "Enter"].map((k) => playerKeyAction(key(k), true)))
    .toEqual(["toggle", "back", "forward", "louder", "quieter", "mute", "fullscreen", null, null]);
  expect(playerKeyAction(key("f"), false)).toBeNull();
  for (const mod of ["metaKey", "ctrlKey", "altKey", "shiftKey"] as const) expect(playerKeyAction(key("m", { [mod]: true }), true)).toBeNull();
  expect(playerKeyAction(key("ArrowLeft", { defaultPrevented: true }), true)).toBeNull();
  expect(playerKeyAction(key("m", { target: at("input") }), true)).toBeNull();
  expect(playerKeyAction(key("m", { target: at("menuitemradio") }), true)).toBeNull();
  expect(playerKeyAction(key(" ", { target: at("button") }), true)).toBeNull();
  expect(playerKeyAction(key("m", { target: at("button") }), true)).toBe("mute");
});
