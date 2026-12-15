import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serveMessageConnector, socketMessageConnector } from "keet-bridge/messaging/socket-connector";
import { createKeetMessageConnector } from "../src/connector/keet-message-connector.ts";
import { withTimeout } from "keet-bridge/runtime/timeout";
import { classifyRelease, releaseMetadata, result } from "../../../compat/report.mjs";
import { assertCurrentKeetBundleCompatible, KeetRpcContractError } from "../src/keet/keet-current-compat.ts";
import { runCurrentKeetSemanticSmoke } from "../src/keet/keet418-smoke.ts";
import { withStandaloneCore418 } from "../src/keet/keet418-standalone-core.ts";
import { sha256Worker } from "../src/keet/worker-integrity.ts";

const [appRoot, archiveSha256, pinPath] = process.argv.slice(2);
const timeoutMs = 20_000;
let phase = "runtime";
let candidate;
let report;
try {
  const manifest = JSON.parse(await readFile(path.join(appRoot, "package.json"), "utf8"));
  candidate = releaseMetadata({
    appVersion: manifest.version,
    archiveSha256,
    workerSha256: await sha256Worker(path.join(appRoot, "core-worker.bundle")),
  });
  const pin = JSON.parse(await readFile(pinPath, "utf8").catch(error => {
    if (error.code === "ENOENT" && process.platform === "win32" && path.basename(pinPath) === "win32-x64.json") return "{}";
    throw error;
  }));
  phase = "rpc-contract";
  const rpc = await assertCurrentKeetBundleCompatible(appRoot);
  phase = "runtime";
  const smoke = await withStandaloneCore418(async ({ api }) => {
    phase = "swarm";
    await withTimeout(api.swarm.ready(), timeoutMs, "swarm.ready");
    phase = "runtime";
    const report = await runCurrentKeetSemanticSmoke({ api, timeoutMs });
    if (process.platform === "win32") {
      // The public bridge socket transport requires POSIX ownership and mode bits.
      await checkRoundTrip(createKeetMessageConnector(api), report.roomId);
    } else {
      await checkSocket(api, report.roomId);
    }
    return report;
  }, { appBundlePath: appRoot, timeoutMs, expectedWorkerSha256: candidate.workerSha256 });
  report = classifyRelease(candidate, pin, {
    coreVersion: smoke.version,
    abi: smoke.abiCeiling,
    requiredMethods: rpc.requiredMethodCount,
  });
} catch (error) {
  report = error instanceof KeetRpcContractError && candidate
    ? result("incompatible", "rpc-contract", candidate)
    : result("blocked", phase === "swarm" ? "swarm" : "runtime", candidate);
}
process.stdout.write(JSON.stringify(report) + "\n");

async function checkSocket(api, roomId) {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), "keet-socket-"));
  let server;
  try {
    const socket = path.join(dir, "bridge.sock");
    server = await serveMessageConnector(socket, createKeetMessageConnector(api), [roomId]);
    const client = socketMessageConnector(socket);
    await checkRoundTrip(client, roomId);
  } finally {
    try {
      await server?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

async function checkRoundTrip(client, roomId) {
  const text = "Keet connector canary";
  if (!(await client.send(roomId, text)).ok || !(await client.history(roomId, { limit: 10 })).some(m => m.text === text)) {
    throw new KeetRpcContractError("Normalized connector round trip did not read back the sent message");
  }
}
