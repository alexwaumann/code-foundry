/**
 * An image's size from its header, as the daemon reads a saved picture's
 * (internal/store/ember/picture.go imageSize): PNG, GIF, JPEG and WebP; null for anything else
 * (AVIF included) and for a header it cannot read.
 */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const size = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const text = (at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
  const byte = (at: number) => b[at] ?? 0;
  if (b.length >= 24 && text(1, 3) === "PNG" && text(12, 4) === "IHDR") return size(view.getUint32(16), view.getUint32(20));
  if (b.length >= 10 && text(0, 4) === "GIF8") return size(view.getUint16(6, true), view.getUint16(8, true));
  if (b.length >= 30 && text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
    const c = 20;
    switch (text(12, 4)) {
      case "VP8X":
        return size(1 + (byte(c + 4) | (byte(c + 5) << 8) | (byte(c + 6) << 16)), 1 + (byte(c + 7) | (byte(c + 8) << 8) | (byte(c + 9) << 16)));
      case "VP8L": {
        if (b[c] !== 0x2f) return null;
        const bits = view.getUint32(c + 1, true);
        return size(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
      }
      case "VP8 ":
        if (b[c + 3] !== 0x9d || b[c + 4] !== 0x01 || b[c + 5] !== 0x2a) return null;
        return size(view.getUint16(c + 6, true) & 0x3fff, view.getUint16(c + 8, true) & 0x3fff);
      default:
        return null;
    }
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // The frame header (SOF0 to SOF15 but DHT, JPG and DAC) holds the height, then the width.
    for (let at = 2; at + 9 <= b.length; ) {
      if (b[at] !== 0xff) return null;
      const marker = byte(at + 1);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return size(view.getUint16(at + 7), view.getUint16(at + 5));
      at += 2 + view.getUint16(at + 2);
    }
  }
  return null;
}
