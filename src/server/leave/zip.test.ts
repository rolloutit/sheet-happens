import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { createZip } from "./zip";

/** Reads the archive back through its central directory, as an unzip tool does. */
function readZip(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let cursor = zip.readUInt32LE(end + 16);
  const entries: { name: string; content: Buffer; method: number; flags: number }[] = [];
  for (let index = 0; index < count; index += 1) {
    expect(zip.readUInt32LE(cursor)).toBe(0x02014b50);
    const flags = zip.readUInt16LE(cursor + 8);
    const method = zip.readUInt16LE(cursor + 10);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const localOffset = zip.readUInt32LE(cursor + 42);
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const dataStart = localOffset + 30 + localNameLength;
    const data = zip.subarray(dataStart, dataStart + compressedSize);
    entries.push({ name, flags, method, content: method === 8 ? inflateRawSync(data) : data });
    cursor += 46 + nameLength;
  }
  return entries;
}

describe("createZip", () => {
  it("round-trips entries with UTF-8 names, deflating only what shrinks", () => {
    const text = Buffer.from(`%PDF-1.7\n${"a".repeat(4000)}`);
    const noise = Buffer.from(Array.from({ length: 64 }, (_, index) => (index * 151) % 256));
    const entries = readZip(
      createZip([
        { name: "Kónya_Tamás.pdf", content: text },
        { name: "photo.jpg", content: noise },
      ]),
    );

    expect(entries.map(({ name }) => name)).toEqual(["Kónya_Tamás.pdf", "photo.jpg"]);
    expect(entries[0]!.content.equals(text)).toBe(true);
    expect(entries[0]!.method).toBe(8);
    expect(entries[1]!.content.equals(noise)).toBe(true);
    expect(entries[1]!.method).toBe(0);
    expect(entries.every(({ flags }) => flags === 0x0800)).toBe(true);
  });

  it("writes a valid empty archive", () => {
    expect(readZip(createZip([]))).toEqual([]);
  });
});
