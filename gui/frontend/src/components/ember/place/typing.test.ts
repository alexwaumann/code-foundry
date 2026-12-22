import { describe, expect, it } from "vitest";
import { tagToken } from "@/lib/prompt";
import { PAUSE, Typing, WARM } from "./typing";

/** Types a key every `every` ms from `from` on, and says when that was over. */
function type(typing: Typing, text: string, from = 0, every = 100, id = "a") {
  let at = from;
  for (let i = 1; i <= text.length; i++) {
    at = from + (i - 1) * every;
    typing.edit(id, text.slice(0, i), at);
  }
  return at;
}

describe("whether the user is writing", () => {
  it("begins with the first key 900 ms into a run, and ends 4 s after the last", () => {
    const typing = new Typing();
    // The ninth key is at 800 ms, the tenth at 900.
    const before = type(typing, "Draft the");
    expect([WARM, before, typing.where(before)]).toEqual([900, 800, null]);
    // Time alone doesn't do it.
    expect(typing.where(2000)).toBeNull();
    typing.edit("a", "Draft ther", 900);
    expect(typing.where(900)).toBe("a");
    expect([PAUSE, typing.where(4900), typing.where(4901)]).toEqual([4000, "a", null]);
  });

  it("goes on through a pause shorter than that, and starts over after a longer one", () => {
    const typing = new Typing();
    typing.edit("a", "One", 0);
    typing.edit("a", "One t", 3900);
    expect(typing.where(3900)).toBe("a");
    typing.edit("a", "One two", 7800);
    expect(typing.where(7800)).toBe("a");
    typing.edit("a", "One two t", 12_000);
    expect(typing.where(12_000)).toBeNull();
    typing.edit("a", "One two three", 12_900);
    expect(typing.where(12_900)).toBe("a");
  });

  it("is over when everything is erased or sent, and the next key is the first of a new run", () => {
    for (const end of [(t: Typing) => { t.edit("a", "", 1100); }, (t: Typing) => { t.over(); }]) {
      const typing = new Typing();
      expect(typing.where(type(typing, "Draft the release"))).toBe("a");
      end(typing);
      expect([typing.where(1700), typing.quiet(1700)]).toEqual([null, Infinity]);
      typing.edit("a", "N", 1800);
      typing.edit("a", "No", 2600);
      expect(typing.where(2600)).toBeNull();
      typing.edit("a", "Now", 2700);
      expect([typing.where(2700), typing.quiet(3000)]).toEqual(["a", 300]);
    }
  });

  it("is in the composer of the latest key", () => {
    const typing = new Typing();
    type(typing, "Draft the release");
    typing.edit("b", "H", 1700);
    expect(typing.where(1700)).toBeNull();
    typing.edit("b", "He", 2600);
    expect(typing.where(2600)).toBe("b");
  });

  it("doesn't begin with a file's chip alone, only with the words after it", () => {
    const typing = new Typing();
    typing.edit("a", "See ", 0);
    const chip = `See ${tagToken({ tagKind: "image", id: "a1", name: "shot.png" })} `;
    typing.edit("a", chip, 1000);
    expect(typing.where(1000)).toBeNull();
    typing.edit("a", `${chip}now`, 1100);
    expect(typing.where(1100)).toBe("a");
  });
});
