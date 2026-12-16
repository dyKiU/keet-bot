import assert from "node:assert/strict";
import test from "node:test";
import { classifyRelease, result } from "../../../compat/report.mjs";
import { scan } from "../../../scripts/publication-check.mjs";
import {
  currentKeetProfileSuppliesAppVersion,
  parseCurrentKeetMethodIds,
  selectCurrentKeetRpcProfile,
} from "../src/keet/keet-current-compat.ts";
import { METHOD_IDS_423 } from "../src/keet/keet418-rpc.ts";

const candidate = { appVersion: "9.0.1", archiveSha256: "a".repeat(64), workerSha256: "b".repeat(64) };
const smoke = { coreVersion: "9.0.2", abi: 99, requiredMethods: 20 };
const baseline = { ...candidate, ...smoke };

test("identical candidates are unchanged and same-version rebuilds are qualified", () => {
  assert.equal(classifyRelease(candidate, baseline, smoke).status, "unchanged");
  const rebuild = { ...candidate, archiveSha256: "c".repeat(64) };
  assert.equal(classifyRelease(rebuild, baseline, smoke).status, "qualified");
});

test("a shifted required method is rejected", () => {
  assert.equal(selectCurrentKeetRpcProfile(METHOD_IDS_423).profile, "4.23");
  assert.throws(() => selectCurrentKeetRpcProfile({
    ...METHOD_IDS_423, "core.addChatMessage": 9999,
  }), /incompatible/);
});

const KEET_428_METHODS = {
  "swarm.ready": 252,
  "core.getVersion": 216,
  "core.getIdentity": 83,
  "core.confirmPairingRequest": 108,
  "core.updateIdentityProfile": 88,
  "core.startPairingIdentity": 110,
  "core.createRoom": 7,
  "core.startPairingRoom": 111,
  "core.getRoomInfo": 13,
  "core.subscribeRecentRooms": 23,
  "core.createInvitation": 92,
  "core.subscribeMembers": 50,
  "core.addChatMessage": 151,
  "core.getChatMessages": 161,
  "core.getChatLength": 158,
  "core.subscribeChatMessages": 170,
  "core.close": 223,
  "core.boot": 228,
};

test("Keet 4.28 renumbers required RPC methods and drops removed pairing calls", () => {
  const registration = (id, namespace, name) =>
    `.register(${id},{onrequest:e=>t.api.${namespace}.${name}(...e)})`;
  const source = Object.entries(KEET_428_METHODS).map(([qualified, id]) => {
    const [namespace, name] = qualified.split(".");
    return registration(id, namespace, name);
  }).join("") + registration(175, "core", "updateTypingIndicator");
  const methods = parseCurrentKeetMethodIds(source);
  const selected = selectCurrentKeetRpcProfile(methods);
  assert.equal(selected.profile, "4.28");
  assert.equal(selected.methodIds["core.addChatMessage"], 151);
  assert.equal(selected.methodIds["core.getChatMessages"], 161);
  assert.equal(selected.methodIds["core.boot"], 228);
  assert.equal(selected.methodIds["swarm.ready"], 252);
  assert.equal(selected.methodIds["core.pairIdentity"], undefined);
  assert.equal(selected.methodIds["core.pairRoom"], undefined);
  assert.equal(selected.methodIds["core.updateTypingIndicator"], 175);
  assert.equal(currentKeetProfileSuppliesAppVersion(selected.profile), true);
  assert.equal(currentKeetProfileSuppliesAppVersion("4.26"), true);
  assert.equal(currentKeetProfileSuppliesAppVersion("4.23"), false);
  assert.equal(currentKeetProfileSuppliesAppVersion("4.18"), false);
  assert.equal(selectCurrentKeetRpcProfile({
    ...METHOD_IDS_423,
    "core.addChatMessage": 105,
    "core.getChatMessages": 142,
    "core.getChatLength": 144,
    "core.subscribeChatMessages": 145,
    "core.close": 222,
    "core.boot": 243,
  }).profile, "4.26");
  assert.throws(() => selectCurrentKeetRpcProfile({
    ...methods, "core.addChatMessage": 105,
  }), /incompatible/);
});

test("only public report fields are returned and invalid outcomes fail", () => {
  const example = { ...candidate, roomId: "example-room", privateLog: "sample message" };
  assert.deepEqual(result("incompatible", "rpc-contract", example).candidate, candidate);
  assert.throws(() => result("qualified", "rpc-contract", baseline));
  assert.throws(() => result("qualified", "smoke", candidate));
  assert.deepEqual(result("blocked", "download-or-layout"), { status: "blocked", reason: "download-or-layout" });
});

test("publication check rejects credentials, invites, private paths and binary data", () => {
  const path = "source/keet-connector/src/example.ts";
  assert.equal(scan(path, Buffer.from("ghp_" + "A".repeat(36))), "credential");
  assert.equal(scan(path, Buffer.from("keet://" + "X".repeat(32))), "invite or private link");
  assert.equal(scan(path, Buffer.from("/Users/" + "example/private")), "personal path");
  assert.equal(scan(path, Buffer.from('roomId: "' + "A".repeat(64) + '"')), "room or peer identifier");
  assert.equal(scan(path, Buffer.from([0, 1])), "binary data");
  assert.equal(scan("source/keet-connector/.env", Buffer.from("A=B")), "unapproved path");
});
