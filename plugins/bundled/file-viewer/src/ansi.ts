/** A line of terminal output as styled text. Escape sequences that are not a colour or a style go. */
export interface AnsiStyle { color?: string; background?: string; bold?: boolean; dim?: boolean; italic?: boolean; underline?: boolean }
export interface AnsiRun { text: string; style?: AnsiStyle }

// The theme has no terminal colours for a page, so these are its own that come nearest.
const basic = ["--cf-text-muted", "--cf-error-text", "--cf-success-text", "--cf-warning-text", "--cf-info-text", "--cf-chart-5", "--cf-chart-2", "--cf-text"];

/** One of the 256 numbered colours: 16 of the theme, a cube of 6 × 6 × 6, and greys. */
function numbered(n: number): string {
  if (n < 16) return `var(${basic[n % 8]})`;
  if (n > 231) return `rgb(${Array(3).fill(8 + (n - 232) * 10).join()})`;
  return `rgb(${[36, 6, 1].map((d) => Math.floor((n - 16) / d) % 6).map((v) => v && 55 + v * 40).join()})`;
}

function apply(style: AnsiStyle, codes: number[]): AnsiStyle {
  let next = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!;
    const place = code >= 40 && code < 50 || code >= 100 ? "background" : "color";
    if (code === 0) next = {};
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 22) { delete next.bold; delete next.dim; }
    else if (code === 23) delete next.italic;
    else if (code === 24) delete next.underline;
    else if (code === 39 || code === 49) delete next[place];
    else if (code === 38 || code === 48) {
      if (codes[++i] === 5) next[place] = numbered(codes[++i] ?? 0);
      else { next[place] = `rgb(${codes.slice(i + 1, i + 4).join()})`; i += 3; }
    } else if (code >= 30 && code < 48 || code >= 90 && code < 108) next[place] = numbered(code % 10);
  }
  return next;
}

export function ansiLine(line: string): AnsiRun[] {
  // A line written over, such as a progress bar, shows as it was last.
  const shown = line.replace(/\r$/, "").replace(/^.*\r/, "");
  const runs: AnsiRun[] = [];
  let style: AnsiStyle = {};
  let at = 0;
  const add = (text: string) => { if (text) runs.push(Object.keys(style).length ? { text, style } : { text }); };
  for (const m of shown.matchAll(/\x1b(?:\[([0-9;:?]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\^_])/g)) {
    add(shown.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[2] === "m") style = apply(style, m[1]!.split(/[;:]/).map(Number));
  }
  add(shown.slice(at));
  return runs;
}
