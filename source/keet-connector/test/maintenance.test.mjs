import assert from "node:assert/strict";
import test from "node:test";
import { classifyRelease, result } from "../../../compat/report.mjs";
import { scan } from "../../../scripts/publication-check.mjs";
import { selectCurrentKeetRpcProfile } from "../src/keet/keet-current-compat.ts";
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
