import { open } from "node:fs/promises";

const file = await open(process.argv[2], "r");
try {
  const header = Buffer.alloc(64);
  await file.read(header, 0, header.length, 0);
  if (!header.subarray(0, 6).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]))
    || header.subarray(8, 11).toString("hex") !== "414902") {
    throw new Error("Expected a little-endian ELF64 type-2 AppImage");
  }
  const sections = header.readUInt16LE(60);
  const sectionSize = header.readUInt16LE(58);
  const offset = Number(header.readBigUInt64LE(40)) + sections * sectionSize;
  const { size } = await file.stat();
  if (!Number.isSafeInteger(offset) || offset < 64 || offset > size - 96 || !sections || sectionSize !== 64) {
    throw new Error("Invalid AppImage filesystem offset");
  }
  const magic = Buffer.alloc(4);
  await file.read(magic, 0, magic.length, offset);
  if (magic.toString("ascii") !== "hsqs") throw new Error("Expected a SquashFS filesystem");
  console.log(offset);
} finally {
  await file.close();
}
