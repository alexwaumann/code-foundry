/** "312 B", "58 KB", "4.2 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The last line counts with or without its line break. */
export function countLines(text: string): string {
  const count = text.split("\n").length - (text === "" || text.endsWith("\n") ? 1 : 0);
  return `${count.toLocaleString("en-US")} ${count === 1 ? "line" : "lines"}`;
}

export function ago(time: string | undefined, now: number): string {
  if (!time) return "";
  const minutes = Math.floor((now - Date.parse(time)) / 60_000);
  if (minutes < 1) return "saved just now";
  if (minutes < 60) return `saved ${minutes}m ago`;
  if (minutes < 48 * 60) return `saved ${Math.floor(minutes / 60)}h ago`;
  return `saved ${Math.floor(minutes / 60 / 24)}d ago`;
}

/** The longest line WebKit wraps in good time. One longer scrolls, whatever the reader chose. */
export const WRAP_MAX_LINE = 50_000;

/** Whether a line of the text is longer than that. */
export function hasLongLine(text: string): boolean {
  if (text.length <= WRAP_MAX_LINE) return false;
  for (let start = 0; ;) {
    const end = text.indexOf("\n", start);
    if ((end < 0 ? text.length : end) - start > WRAP_MAX_LINE) return true;
    if (end < 0) return false;
    start = end + 1;
  }
}

/**
 * Which of a line's parts are shown in `room` px: all that fit, giving up those first in `drop`
 * (indexes, least useful first). `sep` is the width of what goes between two parts. The last
 * one left stays even where it does not fit, and is cut off then.
 */
export function fitting(widths: readonly number[], drop: readonly number[], sep: number, room: number): boolean[] {
  const shown = widths.map(() => true);
  const width = () => widths.reduce((sum, w, i) => sum + (shown[i] ? w : 0), 0) + sep * Math.max(0, shown.filter(Boolean).length - 1);
  for (const i of drop) {
    if (width() <= room || shown.filter(Boolean).length <= 1) break;
    shown[i] = false;
  }
  return shown;
}

/** The text around each count of lines added or taken away, "+3" and "−1": the counts are at odd places. */
export const lineCounts = (text: string): string[] => text.split(/(?<![\w+\u2212])([+\u2212][\d,]+)(?![\w,])/);

/** What a chord's keys are drawn as. */
const KEY_GLYPHS: Record<string, string> = {
  enter: "↵", escape: "Esc", arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→",
  backspace: "⌫", delete: "⌦", tab: "⇥", space: "Space",
};

/**
 * A chord as the app's menus show it, "⌃⌥⇧⌘S", from the spelling a keybinding's setting has
 * ("cmd+s"). "" for none, and for what is no chord.
 */
export function formatChord(chord: string): string {
  const s = chord.trim().toLowerCase();
  if (!s || s === "none") return "";
  // "cmd++" is cmd and the "+" key.
  const parts = s.endsWith("++") ? [...s.slice(0, -2).split("+"), "+"] : s.split("+");
  const key = parts.pop() ?? "";
  if (!key || parts.some((m) => !["cmd", "ctrl", "alt", "shift"].includes(m))) return "";
  const shown = KEY_GLYPHS[key] ?? (key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1));
  return `${parts.includes("ctrl") ? "⌃" : ""}${parts.includes("alt") ? "⌥" : ""}${parts.includes("shift") ? "⇧" : ""}${parts.includes("cmd") ? "⌘" : ""}${shown}`;
}
