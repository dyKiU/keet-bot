import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const INSTALLED_KEET418_BUNDLE_ROOT = "/Applications/Keet.app/Contents/Resources/app";
export const DEFAULT_DISABLED_HYPERCONF_KEY_418 = "ff".repeat(32);

export const WORKER_ARG_ORDER_418 = [
  "storage",
  "devMirrors",
  "devUserRegistry",
  "swarming",
  "hyperconfKey",
  "logFile",
  "logLevel",
  "verbose",
  "buildType",
] as const;

const DEFAULT_WORKER_REL = "core-worker.bundle";
const DEFAULT_PREBUILDS_REL = "node_modules/bare-sidecar/prebuilds";
const DESKTOP_DATA_RELS = [
  "Library/Application Support/Keet",
  ".config/Keet",
  ".local/share/Keet",
  "Library/Application Support/pear",
  "Library/Application Support/pear/app-storage",
  "Library/Application Support/pear/app-storage/by-dkey",
] as const;

export interface Keet418StandaloneNodeOptions {
  appBundlePath?: string | undefined;
  storageDir: string;
  bareBinRelPath?: string | undefined;
  workerRelPath?: string | undefined;
  devMirrors?: boolean | undefined;
  devUserRegistry?: boolean | undefined;
  swarming?: boolean | undefined;
  hyperconfKey?: string | undefined;
  logFile?: string | undefined;
  logLevel?: string | undefined;
  verbose?: boolean | undefined;
  buildType?: string | undefined;
  homeDir?: string | undefined;
}

export interface Keet418WorkerConfig {
  storage: string;
  devMirrors: boolean;
  devUserRegistry: boolean;
  swarming: boolean;
  hyperconfKey: string;
  logFile: string | undefined;
  logLevel: string;
  verbose: boolean;
  buildType: string;
}

export interface Keet418StandaloneNodePlan {
  appBundlePath: string;
  storageDir: string;
  bareBinPath: string;
  coreWorkerPath: string;
  homeDir: string;
  workerConfig: Keet418WorkerConfig;
}

export interface Keet418IndependenceResult {
  independent: boolean;
  violations: string[];
}

export function buildStandaloneNodePlan418(options: Keet418StandaloneNodeOptions): Keet418StandaloneNodePlan {
  const appBundlePath = options.appBundlePath ?? process.env.KEET418_APP_BUNDLE ?? INSTALLED_KEET418_BUNDLE_ROOT;
  const homeDir = options.homeDir ?? os.homedir();
  const bareBinRelPath = options.bareBinRelPath ?? detectBareRel418(appBundlePath);
  const workerRelPath = options.workerRelPath ?? DEFAULT_WORKER_REL;

  const workerConfig: Keet418WorkerConfig = {
    storage: options.storageDir,
    devMirrors: options.devMirrors ?? false,
    devUserRegistry: options.devUserRegistry ?? false,
    swarming: options.swarming ?? true,
    hyperconfKey: options.hyperconfKey ?? DEFAULT_DISABLED_HYPERCONF_KEY_418,
    logFile: options.logFile,
    logLevel: options.logLevel ?? "info",
    verbose: options.verbose ?? false,
    buildType: options.buildType ?? "production",
  };

  return {
    appBundlePath,
    storageDir: options.storageDir,
    bareBinPath: path.join(appBundlePath, bareBinRelPath),
    coreWorkerPath: path.join(appBundlePath, workerRelPath),
    homeDir,
    workerConfig,
  };
}

export function detectBareRel418(appBundlePath: string): string {
  const envRel = stringOrUndefined(process.env.KEET418_BARE_REL);
  if (envRel) return envRel;
  const host = `${process.platform}-${process.arch}`;
  const candidates = process.platform === "darwin" ? [host, "darwin-universal"] : [host];
  const executable = process.platform === "win32" ? "bare.exe" : "bare";
  for (const platform of candidates) {
    const rel = path.join(DEFAULT_PREBUILDS_REL, platform, executable);
    if (existsSync(path.join(appBundlePath, rel))) return rel;
  }
  return path.join(DEFAULT_PREBUILDS_REL, host, executable);
}

export function deriveWorkerArgv418(plan: Keet418StandaloneNodePlan, appVersion?: string): string[] {
  const c = plan.workerConfig;
  return [
    plan.coreWorkerPath,
    c.storage,
    boolArg(c.devMirrors),
    boolArg(c.devUserRegistry),
    boolArg(c.swarming),
    c.hyperconfKey,
    optArg(c.logFile),
    c.logLevel,
    boolArg(c.verbose),
    c.buildType,
    ...(appVersion ? [appVersion] : []),
  ];
}

export function verifyStandaloneIndependence418(plan: Keet418StandaloneNodePlan): Keet418IndependenceResult {
  const violations: string[] = [];
  if (!plan.storageDir.trim()) {
    return {
      independent: false,
      violations: ["storageDir is empty: a standalone Keet 4.18 node needs an explicit dedicated store"],
    };
  }

  const resolvedStore = path.resolve(plan.storageDir);
  for (const rel of DESKTOP_DATA_RELS) {
    const desktopDir = path.resolve(plan.homeDir, rel);
    if (resolvedStore === desktopDir || resolvedStore.startsWith(desktopDir + path.sep)) {
      violations.push(`storageDir is inside the Keet desktop data directory (${rel})`);
    }
  }

  return { independent: violations.length === 0, violations };
}

function boolArg(value: boolean): string {
  return value ? "true" : "false";
}

function optArg(value: string | undefined): string {
  return value === undefined ? "undefined" : value;
}

function stringOrUndefined(value: string | undefined): string | undefined {
  return value && value.trim().length > 0 ? value : undefined;
}
