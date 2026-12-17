import { spawn, type ChildProcess } from "node:child_process";
import { access, lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildStandaloneNodePlan418,
  deriveWorkerArgv418,
  verifyStandaloneIndependence418,
  type Keet418StandaloneNodePlan,
} from "./keet418-standalone-node.js";
import {
  createKeet418Api,
  FramedStream418,
  TinyRpc418,
  type Keet418Any,
  type Keet418Api,
} from "./keet418-rpc.js";
import { assertCurrentKeetBundleCompatible, currentKeetProfileSuppliesAppVersion } from "./keet-current-compat.js";
import { assertKeetWorkerSha256 } from "./worker-integrity.js";

export interface StandaloneCore418Options {
  appBundlePath?: string | undefined;
  storageDir?: string | undefined;
  keepStorage?: boolean | undefined;
  bareBinRelPath?: string | undefined;
  workerRelPath?: string | undefined;
  expectedWorkerSha256?: string | undefined;
  devMirrors?: boolean | undefined;
  devUserRegistry?: boolean | undefined;
  swarming?: boolean | undefined;
  hyperconfKey?: string | undefined;
  logFile?: string | undefined;
  logLevel?: string | undefined;
  verbose?: boolean | undefined;
  buildType?: string | undefined;
  homeDir?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface StandaloneCore418 {
  api: Keet418Api;
  plan: Keet418StandaloneNodePlan;
  storageDir: string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stdout: () => string;
  stderr: () => string;
  endIpc: () => void;
}

export async function withStandaloneCore418<T>(
  fn: (core: StandaloneCore418) => Promise<T>,
  options: StandaloneCore418Options = {},
): Promise<T> {
  const storageDir = options.storageDir ?? await mkdtemp(path.join(os.tmpdir(), "keet418-store-"));
  const plan = buildStandaloneNodePlan418({
    ...options,
    storageDir,
  });
  const independence = verifyStandaloneIndependence418(plan);
  if (!independence.independent) {
    throw new Error(`standalone store independence violation: ${independence.violations.join("; ")}`);
  }
  await assertStorageRootNotSymlink418(storageDir, "standalone Keet 4.18 store");
  await assertStorageRootNotSymlink418(plan.appBundlePath, "standalone Keet 4.18 app root");

  await assertRunnablePlan418(plan);
  if (options.expectedWorkerSha256 !== undefined) {
    await assertKeetWorkerSha256(plan.coreWorkerPath, options.expectedWorkerSha256);
  }
  const compatibility = await assertCurrentKeetBundleCompatible(plan.appBundlePath, path.relative(plan.appBundlePath, plan.coreWorkerPath));
  let appVersion: string | undefined;
  if (currentKeetProfileSuppliesAppVersion(compatibility.profile)) {
    const metadata = JSON.parse(await readFile(path.join(plan.appBundlePath, "package.json"), "utf8"));
    if (typeof metadata.version !== "string" || !metadata.version.trim()) throw new Error("missing Keet app version");
    appVersion = metadata.version;
  }
  const child = spawnCoreWorker418(plan, appVersion);
  let core: StandaloneCore418 | undefined;

  try {
    core = attachClient418(child, plan, compatibility.methodIds);
    await bootStandaloneCore418(core.api, options.timeoutMs);
    return await fn(core);
  } finally {
    await closeCoreGracefully418(core);
    await stopCore418(child);
    if (!options.keepStorage && !options.storageDir) {
      await rm(storageDir, { recursive: true, force: true });
    }
  }
}

export async function bootStandaloneCore418(
  api: Keet418Api,
  timeoutMs = 60_000,
): Promise<Keet418Any> {
  const boot = api.core?.boot;
  if (typeof boot !== "function") throw new Error("current Keet core API does not expose core.boot");
  return await withTimeout418(boot() as Promise<Keet418Any>, timeoutMs, "core.boot");
}

export function spawnCoreWorker418(plan: Keet418StandaloneNodePlan, appVersion?: string): ChildProcess {
  return spawn(plan.bareBinPath, deriveWorkerArgv418(plan, appVersion), {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe", process.platform === "win32" ? "overlapped" : "pipe"],
  });
}

export function attachClient418(child: ChildProcess, plan: Keet418StandaloneNodePlan, methodIds?: Record<string, number>): StandaloneCore418 {
  const stdout: string[] = [];
  const stderr: string[] = [];
  child.stdout?.on("data", (chunk) => stdout.push(String(chunk)));
  child.stderr?.on("data", (chunk) => stderr.push(String(chunk)));

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  const ipc = child.stdio[3] as (NodeJS.ReadWriteStream & { destroy?: () => void }) | null;
  if (!ipc) throw new Error("standalone current-Keet core could not open fd 3 IPC pipe");

  const pipe = new FramedStream418(ipc);
  const rpc = new TinyRpc418((buf) => {
    pipe.write(buf);
  });
  pipe.on("data", (buf: Buffer) => rpc.recv(buf));
  pipe.on("error", (err) => rpc.destroy(err instanceof Error ? err : new Error(String(err))));

  child.once("exit", () => {
    rpc.destroy();
    pipe.destroy();
    ipc.destroy?.();
  });

  return {
    api: createKeet418Api(rpc, methodIds),
    plan,
    storageDir: plan.storageDir,
    exited,
    stdout: () => stdout.join(""),
    stderr: () => stderr.join(""),
    endIpc: () => {
      try {
        pipe.end();
      } catch {
        ipc.end();
      }
    },
  };
}

async function assertRunnablePlan418(plan: Keet418StandaloneNodePlan): Promise<void> {
  await canAccess(plan.bareBinPath, constants.X_OK, "bare binary is not executable");
  await canAccess(plan.coreWorkerPath, constants.R_OK, "core worker is not readable");
}

async function assertStorageRootNotSymlink418(storageDir: string, label: string): Promise<void> {
  await rejectSymlinkedExistingAncestors418(path.dirname(storageDir), `${label} ancestor`);
  try {
    if ((await lstat(storageDir)).isSymbolicLink()) {
      throw new Error(`${label} must not be a symlink: ${storageDir}`);
    }
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
}

async function rejectSymlinkedExistingAncestors418(target: string, label: string): Promise<void> {
  const resolved = path.resolve(target);
  const { root } = path.parse(resolved);
  let current = root;
  for (const part of resolved.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      if (path.dirname(current) !== root && (await lstat(current)).isSymbolicLink()) {
        throw new Error(`${label} must not be a symlink: ${current}`);
      }
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
  }
}

async function canAccess(file: string, mode: number, message: string): Promise<void> {
  try {
    await access(file, mode);
  } catch {
    throw new Error(`${message}: ${file}`);
  }
}

async function withTimeout418<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function closeCoreGracefully418(core: StandaloneCore418 | undefined): Promise<void> {
  if (!core) return;
  core.endIpc();
  await Promise.race([
    core.exited,
    new Promise<undefined>((resolve) => setTimeout(resolve, 20_000)),
  ]);
}

async function stopCore418(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
