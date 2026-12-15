import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";

const workerDigest = /^[a-f0-9]{64}$/;

export async function readQualifiedWorkerSha256(
  platform = process.platform,
  arch = process.arch,
): Promise<string> {
  const target = `${platform}-${arch}`;
  if (target !== "linux-x64" && target !== "darwin-arm64" && target !== "win32-x64") {
    throw new Error(`No qualified Keet worker pin for ${target}`);
  }
  const pinUrl = new URL(`../../../../compat/${target}.json`, import.meta.url);
  const pin = JSON.parse(await readFile(pinUrl, "utf8"));
  if (typeof pin?.workerSha256 !== "string" || !workerDigest.test(pin.workerSha256)) {
    throw new Error(`Invalid qualified Keet worker SHA-256 for ${target}`);
  }
  return pin.workerSha256;
}

export async function sha256Worker(file: string): Promise<string> {
  if (process.platform === "win32" && (await lstat(file)).isSymbolicLink()) {
    throw new Error("Keet worker bundle must not be a symlink");
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const prior = await handle.stat({ bigint: true });
    if (!prior.isFile()) throw new Error("Keet worker bundle must be a regular file");
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    const after = await handle.stat({ bigint: true });
    if (prior.size !== after.size || prior.mtimeNs !== after.mtimeNs || prior.ctimeNs !== after.ctimeNs) {
      throw new Error("Keet worker bundle changed during verification");
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

export async function assertKeetWorkerSha256(file: string, expected: string): Promise<void> {
  if (!workerDigest.test(expected)) throw new Error("Invalid expected Keet worker SHA-256");
  const actual = await sha256Worker(file);
  if (actual !== expected) {
    throw new Error(`Keet worker SHA-256 mismatch: expected ${expected}, found ${actual}`);
  }
}
