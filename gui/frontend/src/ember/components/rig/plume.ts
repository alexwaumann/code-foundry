import { lerp, smooth } from "./pose";

// The lower curves stay fixed around the face while the tips curl in succession.
// All four poses of a layer have the same Bézier segments, so they mix.
const BASE = "C61 59 49 68 32 68C15 68 3 59 3 43Z";
const FIRE = [
  "M3 43C3 32 11 27 9 17C15 19 17 24 17 27C19 15 35 14 36 2C46 9 45 19 43 25C48 24 50 20 51 17C52 26 61 32 61 43" + BASE,
  "M3 43C3 31 12 24 7 13C14 15 17 21 18 25C19 17 28 14 26 5C38 7 44 17 42 27C47 26 51 24 53 20C51 30 61 31 61 43" + BASE,
  "M3 43C3 34 10 29 10 20C14 22 16 26 16 29C21 14 32 9 32 0C43 7 42 15 41 22C46 21 48 17 47 13C55 19 61 34 61 43" + BASE,
  "M3 43C3 30 12 25 11 16C16 20 16 23 17 26C20 16 39 16 41 6C47 14 45 22 43 27C48 26 52 22 52 17C54 27 61 31 61 43" + BASE,
];
const RIM = "C57 58 45 65 32 65S7 58 7 47Z";
const CORE = [
  "M7 47C7 32 28 31 34 15C37 20 37 25 35 29C40 29 44 28 47 27C47 34 57 35 57 47" + RIM,
  "M7 47C7 34 21 31 27 16C33 20 35 25 34 29C39 30 45 30 48 28C48 35 57 36 57 47" + RIM,
  "M7 47C7 36 22 31 29 12C35 17 35 23 33 27C38 27 43 26 45 23C45 34 57 34 57 47" + RIM,
  "M7 47C7 33 24 32 32 18C36 23 36 26 34 30C39 30 45 30 48 28C48 34 57 36 57 47" + RIM,
];

const NUMBER = /-?[\d.]+/g;
const tenth = (v: number) => Math.round(v * 10) / 10;

function layer(paths: readonly string[], base: number) {
  const poses = paths.map((path) => (path.match(NUMBER) ?? []).map(Number));
  // What stands before each number: a command letter or a space.
  const marks = (paths[0] ?? "").split(NUMBER).map((mark) => mark.trim() || " ");
  /** The outline `phase` poses in, `heat` times its height, its tips `lag` to the side. */
  return (phase: number, heat: number, lag: number): string => {
    const turn = Math.floor(phase);
    const from = poses[turn % 4] ?? [];
    const to = poses[(turn + 1) % 4] ?? [];
    const t = smooth(phase - turn);
    let d = "";
    for (let i = 0; i < from.length; i += 2) {
      const x = lerp(from[i] ?? 0, to[i] ?? 0, t);
      const y = lerp(from[i + 1] ?? 0, to[i + 1] ?? 0, t);
      const up = Math.max(0, base - y);
      d += (marks[i] ?? " ") + String(tenth(x + lag * (up / base) ** 1.35))
        + " " + String(tenth(up > 0 ? base - up * heat : y));
    }
    return d + "Z";
  };
}

export const fire = layer(FIRE, 46);
export const core = layer(CORE, 47);
