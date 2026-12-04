import path from "node:path";

import {
  readBareBundleHeader,
  readBareBundleText,
  resolveBareBundleFile,
} from "./bare-bundle.js";
import { METHOD_IDS_418, METHOD_IDS_423 } from "./keet418-rpc.js";

const RPC_SERVER_SPECIFIER = "/node_modules/@holepunchto/keet-core/lib/rpc/server.js";
const METHOD_IDS_426 = {
  ...METHOD_IDS_423,
  "core.addChatMessage": 105,
  "core.getChatMessages": 142,
  "core.getChatLength": 144,
  "core.subscribeChatMessages": 145,
  "core.close": 222,
  "core.boot": 243,
};
const profiles = [["4.18", METHOD_IDS_418], ["4.23", METHOD_IDS_423], ["4.26", METHOD_IDS_426]] as const;
type RpcProfile = typeof profiles[number][0];

export class KeetRpcContractError extends Error {}

export interface CurrentKeetCompatibilityReport {
  compatible: true;
  bundle: string;
  rpcServerFile: string;
  registrationCount: number;
  requiredMethodCount: number;
  profile: RpcProfile;
  methodIds: Record<string, number>;
}

/**
 * Read the tiny-buffer-rpc registration table embedded in a bundled Keet core.
 * The protocol was introduced by Keet 4.18 and is also used by Keet 4.19.
 */
export function parseCurrentKeetMethodIds(source: string): Record<string, number> {
  const methods: Record<string, number> = {};
  for (const registration of source.split(".register(").slice(1)) {
    const id = Number(registration.match(/^(\d+)/)?.[1]);
    const method = registration.match(/\.api\.([A-Za-z0-9_$]+)\.([A-Za-z0-9_$]+)\(\.\.\.[A-Za-z0-9_$]+\)/);
    if (!Number.isInteger(id) || !method) continue;
    methods[`${method[1]}.${method[2]}`] = id;
  }
  return methods;
}

export function assertCurrentKeetMethodIds(methods: Record<string, number>): void {
  selectCurrentKeetRpcProfile(methods);
}

export function selectCurrentKeetRpcProfile(methods: Record<string, number>): {
  profile: RpcProfile;
  methodIds: Record<string, number>;
} {
  for (const [profile, expected] of profiles) {
    if (Object.entries(expected).every(([name, id]) => methods[name] === id)) {
      const methodIds: Record<string, number> = { ...expected };
      const typingId = methods["core.updateTypingIndicator"];
      if (Number.isInteger(typingId) && typingId >= 0) methodIds["core.updateTypingIndicator"] = typingId;
      return { profile, methodIds };
    }
  }
  const mismatches: string[] = [];
  for (const [name, expectedId] of Object.entries(METHOD_IDS_418)) {
    const actualId = methods[name];
    if (actualId !== expectedId) {
      mismatches.push(`${name}: expected ${expectedId}, got ${actualId ?? "missing"}`);
    }
  }
  if (mismatches.length > 0) {
    throw new KeetRpcContractError(`current Keet RPC table is incompatible with the wrapper: ${mismatches.join("; ")}`);
  }
  throw new KeetRpcContractError("current Keet RPC table is incompatible with the wrapper");
}

export async function assertCurrentKeetBundleCompatible(
  appBundlePath: string,
  workerRelPath = "core-worker.bundle",
): Promise<CurrentKeetCompatibilityReport> {
  const bundle = path.join(appBundlePath, workerRelPath);
  const header = await readBareBundleHeader(bundle);
  const rpcServerFile = resolveBareBundleFile(header, RPC_SERVER_SPECIFIER);
  if (!rpcServerFile) {
    throw new KeetRpcContractError(`current Keet core bundle does not contain ${RPC_SERVER_SPECIFIER}`);
  }
  const methods = parseCurrentKeetMethodIds(await readBareBundleText(bundle, rpcServerFile));
  const selected = selectCurrentKeetRpcProfile(methods);
  return {
    compatible: true,
    bundle,
    rpcServerFile,
    registrationCount: Object.keys(methods).length,
    requiredMethodCount: Object.keys(METHOD_IDS_418).length,
    ...selected,
  };
}
