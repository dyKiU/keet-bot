export type SessionKeyFn = (ctx: { roomId: string; memberId: string }) => string;

export const roomSession: SessionKeyFn = ({ roomId }) => {
  assertNonEmpty(roomId, "room id");
  return `bridge:${roomId}`;
};

export const memberSession: SessionKeyFn = ({ roomId, memberId }) => {
  assertNonEmpty(roomId, "room id");
  assertNonEmpty(memberId, "member id");
  return `bridge:${roomId}:${memberId}`;
};

function assertNonEmpty(value: string, label: string): void {
  if (value.trim().length === 0) throw new Error(`${label} must be a non-empty string`);
}
