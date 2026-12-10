/**
 * Go's http.DetectContentType (net/http/sniff.go), which the daemon's attachments, backdrops
 * and file reads use to type bytes: the first 512 bytes against its signatures in its order,
 * else text or binary.
 */

const enc = new TextEncoder();
const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const isWS = (b: number) => b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20;

type Sig = (d: Uint8Array, firstNonWS: number) => string;

function exact(sig: string, ct: string): Sig {
  const p = bytes(sig);
  return (d) => (d.length >= p.length && p.every((b, i) => d[i] === b) ? ct : "");
}

function masked(mask: string, pat: string, ct: string, skipWS = false): Sig {
  const m = bytes(mask);
  const p = bytes(pat);
  return (d, ws) => {
    const data = skipWS ? d.subarray(ws) : d;
    if (data.length < p.length) return "";
    return p.every((b, i) => ((data[i] ?? 0) & (m[i] ?? 0)) === b) ? ct : "";
  };
}

function html(tag: string): Sig {
  const h = enc.encode(tag);
  return (d, ws) => {
    const data = d.subarray(ws);
    if (data.length < h.length + 1) return "";
    for (const [i, b] of h.entries()) {
      let db = data[i] ?? 0;
      if (b >= 0x41 && b <= 0x5a) db &= 0xdf;
      if (b !== db) return "";
    }
    const tt = data[h.length];
    return tt === 0x20 || tt === 0x3e ? "text/html; charset=utf-8" : "";
  };
}

const mp4: Sig = (d) => {
  if (d.length < 12) return "";
  const box = ((d[0] ?? 0) << 24) | ((d[1] ?? 0) << 16) | ((d[2] ?? 0) << 8) | (d[3] ?? 0);
  if (d.length < box || box % 4 !== 0) return "";
  if (String.fromCharCode(...d.subarray(4, 8)) !== "ftyp") return "";
  for (let st = 8; st < box; st += 4) {
    if (st === 12) continue; // the version
    if (String.fromCharCode(...d.subarray(st, st + 3)) === "mp4") return "video/mp4";
  }
  return "";
};

const text: Sig = (d, ws) => {
  for (const b of d.subarray(ws)) if (b <= 0x08 || b === 0x0b || (b >= 0x0e && b <= 0x1a) || (b >= 0x1c && b <= 0x1f)) return "";
  return "text/plain; charset=utf-8";
};

const zeros = (n: number) => "\x00".repeat(n);

const SIGNATURES: Sig[] = [
  ...["<!DOCTYPE HTML", "<HTML", "<HEAD", "<SCRIPT", "<IFRAME", "<H1", "<DIV", "<FONT", "<TABLE", "<A", "<STYLE", "<TITLE", "<B", "<BODY", "<BR", "<P", "<!--"].map(html),
  masked("\xFF\xFF\xFF\xFF\xFF", "<?xml", "text/xml; charset=utf-8", true),
  exact("%PDF-", "application/pdf"),
  exact("%!PS-Adobe-", "application/postscript"),
  masked("\xFF\xFF\x00\x00", "\xFE\xFF\x00\x00", "text/plain; charset=utf-16be"),
  masked("\xFF\xFF\x00\x00", "\xFF\xFE\x00\x00", "text/plain; charset=utf-16le"),
  masked("\xFF\xFF\xFF\x00", "\xEF\xBB\xBF\x00", "text/plain; charset=utf-8"),
  exact("\x00\x00\x01\x00", "image/x-icon"),
  exact("\x00\x00\x02\x00", "image/x-icon"),
  exact("BM", "image/bmp"),
  exact("GIF87a", "image/gif"),
  exact("GIF89a", "image/gif"),
  masked("\xFF\xFF\xFF\xFF\x00\x00\x00\x00\xFF\xFF\xFF\xFF\xFF\xFF", "RIFF\x00\x00\x00\x00WEBPVP", "image/webp"),
  exact("\x89PNG\x0D\x0A\x1A\x0A", "image/png"),
  exact("\xFF\xD8\xFF", "image/jpeg"),
  masked("\xFF\xFF\xFF\xFF\x00\x00\x00\x00\xFF\xFF\xFF\xFF", "FORM\x00\x00\x00\x00AIFF", "audio/aiff"),
  masked("\xFF\xFF\xFF", "ID3", "audio/mpeg"),
  masked("\xFF\xFF\xFF\xFF\xFF", "OggS\x00", "application/ogg"),
  masked("\xFF\xFF\xFF\xFF\xFF\xFF\xFF\xFF", "MThd\x00\x00\x00\x06", "audio/midi"),
  masked("\xFF\xFF\xFF\xFF\x00\x00\x00\x00\xFF\xFF\xFF\xFF", "RIFF\x00\x00\x00\x00AVI ", "video/avi"),
  masked("\xFF\xFF\xFF\xFF\x00\x00\x00\x00\xFF\xFF\xFF\xFF", "RIFF\x00\x00\x00\x00WAVE", "audio/wave"),
  mp4,
  exact("\x1A\x45\xDF\xA3", "video/webm"),
  masked(`${zeros(34)}\xFF\xFF`, `${zeros(34)}LP`, "application/vnd.ms-fontobject"),
  exact("\x00\x01\x00\x00", "font/ttf"),
  exact("OTTO", "font/otf"),
  exact("ttcf", "font/collection"),
  exact("wOFF", "font/woff"),
  exact("wOF2", "font/woff2"),
  exact("\x1F\x8B\x08", "application/x-gzip"),
  exact("PK\x03\x04", "application/zip"),
  exact("Rar!\x1A\x07\x00", "application/x-rar-compressed"),
  exact("Rar!\x1A\x07\x01\x00", "application/x-rar-compressed"),
  exact("\x00\x61\x73\x6D", "application/wasm"),
  text,
];

/** http.DetectContentType: always a type, "application/octet-stream" when nothing else fits. */
export function detectContentType(data: Uint8Array): string {
  const d = data.subarray(0, 512);
  let ws = 0;
  while (ws < d.length && isWS(d[ws] ?? 0)) ws++;
  for (const sig of SIGNATURES) {
    const ct = sig(d, ws);
    if (ct) return ct;
  }
  return "application/octet-stream";
}
