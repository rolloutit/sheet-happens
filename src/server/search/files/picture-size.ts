/**
 * How many pixels a PNG or a JPEG says it has, from its first bytes and without unpacking it: 800 KB
 * can hold 256 million of them. `null` when it is neither.
 */
export function pictureSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  try {
    // PNG: the first chunk is always the header, and starts with the size.
    if (view.getUint32(0) === 0x89504e47 && view.getUint32(12) === 0x49484452) {
      return { width: view.getUint32(16), height: view.getUint32(20) };
    }
    if (view.getUint16(0) !== 0xffd8) return null;

    // JPEG: a list of segments, each a marker and its own length. The size is in the frame header.
    for (let at = 2; view.getUint8(at) === 0xff;) {
      const marker = view.getUint8(at + 1);
      // Any number of these may stand before a marker.
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      if (isFrame) return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
      at += 2 + view.getUint16(at + 2);
    }
  } catch {
    // Cut off before the size.
  }
  return null;
}
