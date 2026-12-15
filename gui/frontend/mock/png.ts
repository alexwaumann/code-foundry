/**
 * The PNGs the mock daemon's fixtures and the e2e specs draw. Like mock/pdf.ts it imports
 * nothing of the mock: a spec runs in Playwright's Node, which refuses the JSON imports of
 * mock/gen that the rest of the mock leads to.
 */
import { crc32, deflateSync } from "node:zlib";

/** A small RGB fixture with one unfiltered scanline per row. */
export function fixturePng(width: number, height: number, paint?: (row: Buffer, y: number) => void): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8); // 8 bits, RGB
  const row = Buffer.alloc(1 + width * 3, 0x60);
  row[0] = 0; // no filter
  const rows = Buffer.concat(Array.from({ length: height }, (_, y) => {
    if (!paint) return row;
    const line = Buffer.from(row);
    paint(line.subarray(1), y);
    return line;
  }));
  return Uint8Array.from(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]));
}

/** The release notes thumbnail, then links, then the revision after feedback. */
export function previewImage(revision: number) {
  return fixturePng(480, 264, (row, y) => {
    const rect = (x: number, top: number, width: number, height: number, rgb: number[]) => {
      if (y >= top && y < top + height) row.fill(Buffer.from(rgb), x * 3, (x + width) * 3);
    };
    row.fill(249);
    rect(32, 32, revision ? 232 : 136, 18, [35, 41, 56]);
    rect(32, 68, 416, 2, [220, 222, 228]);
    if (revision >= 2) rect(32, 92, 78, 12, [111, 71, 185]);
    for (let i = 0; i < (revision ? 3 : 1); i++) {
      const top = (revision >= 2 ? 132 : 96) + 36 * i;
      rect(32, top, 9, 9, [111, 71, 185]);
      rect(56, top, [210, 260, 166][i] ?? 0, 9, [112, 120, 138]);
      if (revision >= 2) rect(revision === 3 ? 378 : 353, top - 4, 70, 17, [178, 195, 251]);
    }
  });
}
