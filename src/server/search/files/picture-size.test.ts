import { describe, expect, it } from "vitest";

import { pictureSize } from "./picture-size";

const png = (width: number, height: number) => {
  const bytes = Buffer.alloc(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};

describe("pictureSize", () => {
  it("reads the header of a PNG", () => {
    expect(pictureSize(png(16_000, 12_000))).toEqual({ width: 16_000, height: 12_000 });
  });

  it("finds the frame of a JPEG behind its other segments", () => {
    const jpeg = Buffer.from([
      ...[0xff, 0xd8, 0xff, 0xe1, 0, 4, 1, 2],
      // A Huffman table: its marker is among those of the frames.
      ...[0xff, 0xc4, 0, 3, 9],
      ...[0xff, 0xff, 0xc2, 0, 11, 8, 0x0f, 0xc0, 0x0b, 0xd0, 1, 0, 0, 0],
    ]);
    expect(pictureSize(jpeg)).toEqual({ width: 3024, height: 4032 });
    // Seen through a view that starts somewhere inside a larger buffer.
    const shifted = Buffer.concat([Buffer.alloc(5), jpeg]).subarray(5);
    expect(pictureSize(shifted)).toEqual({ width: 3024, height: 4032 });
  });

  it("answers nothing for anything else", () => {
    for (const bytes of [
      new Uint8Array(),
      png(1, 1).subarray(0, 18),
      Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]),
      Buffer.from([0xff, 0xd8, 0, 0, 0, 0]),
      Buffer.from("%PDF-1.4 something"),
    ]) {
      expect(pictureSize(bytes)).toBeNull();
    }
  });
});
