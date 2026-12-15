import assert from "node:assert/strict";
import test from "node:test";

import { memberSession, roomSession } from "../src/sessions/session-key.js";

test("roomSession scopes sessions to the room", () => {
  assert.equal(roomSession({ roomId: "room-1", memberId: "member-1" }), "bridge:room-1");
  assert.throws(() => roomSession({ roomId: "", memberId: "member-1" }), /room id must be a non-empty string/);
  assert.throws(() => roomSession({ roomId: "   ", memberId: "member-1" }), /room id must be a non-empty string/);
});

test("memberSession scopes sessions to the room and member", () => {
  assert.equal(memberSession({ roomId: "room-1", memberId: "member-1" }), "bridge:room-1:member-1");
  assert.throws(() => memberSession({ roomId: "room-1", memberId: "" }), /member id must be a non-empty string/);
  assert.throws(() => memberSession({ roomId: "room-1", memberId: "\t" }), /member id must be a non-empty string/);
});
