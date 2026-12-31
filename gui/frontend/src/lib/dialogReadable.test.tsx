import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { themes } from "@/themes";
import { answerReadable, computedHex, useReadableScope, type ReadableScope } from "./dialogReadable";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("style");
});

const slotsOf = (slots: Readonly<Record<string, string>>) => (slot: string) => slots[slot] ?? null;

describe("answerReadable", () => {
  // A guarded question is drawn in the user's theme: none of the app's own may fall back.
  it.each(themes.map((t) => [t.id, t] as const))("%s keeps the answer readable", (_id, theme) => {
    expect(answerReadable(slotsOf(theme.slots))).toBe(true);
  });

  it("a theme that paints the text in its background's colour does not", () => {
    const theme = themes[0];
    if (!theme) throw new Error("no themes");
    const flat = Object.fromEntries(Object.keys(theme.slots).map((k) => [k, "#14181e"]));
    expect(answerReadable(slotsOf(flat))).toBe(false);
  });

  it("nor one whose main button's label disappears on its fill alone", () => {
    const theme = themes[0];
    if (!theme) throw new Error("no themes");
    const accent = theme.slots["--cf-accent"] ?? "";
    expect(answerReadable(slotsOf({ ...theme.slots, "--cf-accent-foreground": accent }))).toBe(false);
  });

  it("a slot it cannot read counts as unreadable", () => {
    const theme = themes[0];
    if (!theme) throw new Error("no themes");
    expect(answerReadable((slot) => (slot === "--cf-text" ? null : (theme.slots[slot] ?? null)))).toBe(false);
  });

  it("paints a tint over what it sits on", () => {
    // Text at 10% over the dialog is its background, near enough.
    const base = { "--cf-canvas": "#000000", "--cf-surface-overlay": "#202020", "--cf-text": "#ffffff1a", "--cf-text-muted": "#bbbbbb", "--cf-accent": "#0060df", "--cf-accent-foreground": "#ffffff", "--cf-error": "#b62324", "--cf-error-foreground": "#ffffff", "--cf-error-text": "#ff8080", "--cf-warning-text": "#e3b341" };
    expect(answerReadable(slotsOf(base))).toBe(false);
    expect(answerReadable(slotsOf({ ...base, "--cf-text": "#ffffff" }))).toBe(true);
  });
});

describe("computedHex", () => {
  it.each([
    ["rgb(20, 24, 30)", "#14181eff"],
    ["rgba(255, 255, 255, 0.5)", "#ffffff80"],
    ["rgb(20 24 30 / 50%)", "#14181e80"],
    ["oklch(0.5 0.1 200)", null],
    ["", null],
  ])("%s", (colour, want) => {
    expect(computedHex(colour)).toBe(want);
  });
});

describe("useReadableScope", () => {
  /** The window's slots as getComputedStyle resolves them: the probe's `color: var(--slot)`. */
  const computed = window.getComputedStyle.bind(window);
  function windowSlots(slots: Readonly<Record<string, string>>) {
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const style = computed(el, pseudo);
      const slot = /^var\((.+)\)$/.exec((el as HTMLElement).style.color)?.[1];
      if (!slot) return style;
      const hex = slots[slot] ?? "#000000";
      const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
      const color = `rgb(${String(n(1))}, ${String(n(3))}, ${String(n(5))})`;
      return new Proxy(style, { get: (target, key) => (key === "color" ? color : (Reflect.get(target, key, target) as unknown)) });
    });
  }

  function Probe({ guarded, onScope }: { guarded: boolean; onScope: (s: ReadableScope) => void }) {
    onScope(useReadableScope(guarded));
    return null;
  }

  const theme = themes.find((t) => t.scheme === "dark");
  if (!theme) throw new Error("no dark theme");

  it("is nothing for a dialog the user opened, whatever the theme", () => {
    windowSlots({});
    let scope: ReadableScope = {};
    render(<Probe guarded={false} onScope={(s) => (scope = s)} />);
    expect(scope).toEqual({});
  });

  it("is nothing while the theme reads, and the default theme once it does not, as the theme changes", () => {
    windowSlots(theme.slots);
    let scope: ReadableScope = {};
    render(<Probe guarded onScope={(s) => (scope = s)} />);
    expect(scope).toEqual({});
    windowSlots(Object.fromEntries(Object.keys(theme.slots).map((k) => [k, "#14181e"])));
    // A change of theme sets the root's slots (lib/theme.ts), which the hook watches.
    act(() => {
      document.documentElement.style.setProperty("--cf-text", "#14181e");
    });
    return vi.waitFor(() => {
      expect(scope["data-readable"]).toBe("fallback");
      expect(scope["data-theme-scope"]).toBe("");
      expect(scope.className).toBe("dark");
      expect((scope.style as Record<string, string> | undefined)?.["--cf-text"]).toMatch(/^#/);
    });
  });
});
