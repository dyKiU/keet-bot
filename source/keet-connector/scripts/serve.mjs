import { parseArgs } from "node:util";
import { lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { serveMessageConnector } from "keet-bridge/messaging/socket-connector";
import { createKeetMessageConnector } from "../src/connector/keet-message-connector.ts";
import { withStandaloneCore418 } from "../src/keet/keet418-standalone-core.ts";
import { readQualifiedWorkerSha256 } from "../src/keet/worker-integrity.ts";

const { values } = parseArgs({
  options: { "app-root": { type: "string" }, store: { type: "string" }, socket: { type: "string" }, room: { type: "string" } },
});
const { "app-root": appBundlePath, store: storageDir, socket, room } = values;
if (![appBundlePath, storageDir, socket].every(value => value && path.isAbsolute(value)) || !room?.trim()) {
  console.error("Usage: npm run serve -- --app-root PATH --store PATH --socket PATH --room ROOM");
  process.exit(2);
}

const shutdown = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => shutdown.abort());
try {
  const expectedWorkerSha256 = await readQualifiedWorkerSha256();
  await mkdir(storageDir, { mode: 0o700 }).catch(error => {
    if (error.code !== "EEXIST") throw error;
  });
  const stat = await lstat(storageDir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new Error("The store must be an owner-only directory");
  }
  await withStandaloneCore418(async core => {
    const service = await serveMessageConnector(socket, createKeetMessageConnector(core.api), [room]);
    try {
      if (!shutdown.signal.aborted) {
        await Promise.race([core.exited, new Promise(resolve => shutdown.signal.addEventListener("abort", resolve, { once: true }))]);
        if (!shutdown.signal.aborted) throw new Error("Keet worker exited");
      }
    } finally {
      await service.close();
    }
  }, { appBundlePath, storageDir, expectedWorkerSha256 });
} catch (error) {
  console.error(error instanceof Error ? error.message : "Keet connector failed");
  process.exitCode = 1;
}
